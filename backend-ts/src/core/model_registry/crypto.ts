import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Compatible with Python `cryptography.fernet.Fernet` plus Loom's
 * `app/core/model_registry/crypto.py` key derivation rules.
 *
 * Token layout (decoded bytes):
 *   0x80 | timestamp(8, big-endian) | IV(16) | AES-128-CBC ciphertext | HMAC-SHA256(32)
 *
 * The HMAC covers every byte before the trailing signature. Encryption uses
 * PKCS#7 padding and a URL-safe base64 envelope with padding.
 */

const VERSION = 0x80;
const IV_LENGTH = 16;
const HMAC_LENGTH = 32;
const MIN_CIPHERTEXT_LENGTH = 16;

export class DecryptionFailed extends Error {
  constructor(message = 'ciphertext was not produced with the current master key') {
    super(message);
    this.name = 'DecryptionFailed';
  }
}

export interface FernetDecryptOptions {
  /** Matches Python Fernet.decrypt(ttl=...). Omit for no TTL check. */
  ttlSeconds?: number;
}

export interface FernetCipher {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string | Uint8Array, options?: FernetDecryptOptions): string;
  fingerprint(plaintext: string): string;
}

function decodeStrictFernetKey(raw: string): Buffer | null {
  // Python's Fernet uses urlsafe_b64decode, which accepts both the URL-safe
  // and standard base64 alphabets for an otherwise valid 32-byte key.
  if (!/^[A-Za-z0-9+/_-]{43}=$/.test(raw)) return null;
  const decoded = Buffer.from(raw, 'base64');
  return decoded.length === 32 ? decoded : null;
}

/**
 * Python `_derive` behavior:
 *   - a valid Fernet key string is used as-is;
 *   - anything else is treated as a passphrase and hashed with SHA-256.
 *
 * Returns the raw 32-byte key material used by AES/Fernet.
 */
export function deriveFernetKey(raw: string): Buffer {
  if (typeof raw !== 'string') {
    throw new TypeError('master key must be a string');
  }
  const direct = decodeStrictFernetKey(raw);
  if (direct) return direct;
  return createHash('sha256').update(raw, 'utf8').digest();
}

function encodeUrlSafeBase64(buffer: Buffer): string {
  return buffer.toString('base64').replaceAll('+', '-').replaceAll('/', '_');
}

function decodeTokenStrict(token: string): Buffer {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(token) || token.length % 4 !== 0) {
    throw new DecryptionFailed('token is not valid url-safe base64');
  }
  const decoded = Buffer.from(token, 'base64url');
  if (encodeUrlSafeBase64(decoded) !== token) {
    throw new DecryptionFailed('token is not canonical url-safe base64');
  }
  return decoded;
}

export function createFernetCipher(masterKey?: string): FernetCipher {
  let keyMaterial: Buffer;
  if (!masterKey) {
    console.warn(
      'LOOM_MASTER_KEY not set: using ephemeral process key, encrypted API keys will not survive restarts (dev/test only)',
    );
    keyMaterial = randomBytes(32);
  } else {
    keyMaterial = deriveFernetKey(masterKey);
  }

  // cryptography.fernet.Fernet: signing key = key[:16], encryption key = key[16:].
  const signingKey = keyMaterial.subarray(0, 16);
  const encryptionKey = keyMaterial.subarray(16, 32);

  return {
    encrypt(plaintext: string): string {
      if (typeof plaintext !== 'string') {
        throw new TypeError('plaintext must be a string');
      }
      const timestamp = Buffer.alloc(8);
      timestamp.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)));
      const iv = randomBytes(IV_LENGTH);
      const cipher = createCipheriv('aes-128-cbc', encryptionKey, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const body = Buffer.concat([Buffer.from([VERSION]), timestamp, iv, ciphertext]);
      const mac = createHmac('sha256', signingKey).update(body).digest();
      return encodeUrlSafeBase64(Buffer.concat([body, mac]));
    },

    decrypt(ciphertext: string | Uint8Array, options?: FernetDecryptOptions): string {
      let token: string;
      if (typeof ciphertext === 'string') {
        token = ciphertext;
      } else if (ciphertext instanceof Uint8Array) {
        token = Buffer.from(ciphertext).toString('utf8');
      } else {
        throw new DecryptionFailed('ciphertext must be a string or bytes');
      }

      const data = decodeTokenStrict(token);
      const minimumLength = 1 + 8 + IV_LENGTH + MIN_CIPHERTEXT_LENGTH + HMAC_LENGTH;
      if (data.length < minimumLength) {
        throw new DecryptionFailed('token is too short');
      }

      const version = data[0];
      if (version !== VERSION) {
        throw new DecryptionFailed('unsupported fernet token version');
      }

      const hmacStart = data.length - HMAC_LENGTH;
      const body = data.subarray(0, hmacStart);
      const receivedMac = data.subarray(hmacStart);
      const expectedMac = createHmac('sha256', signingKey).update(body).digest();
      if (!timingSafeEqual(receivedMac, expectedMac)) {
        throw new DecryptionFailed();
      }

      const timestamp = data.readBigUInt64BE(1);
      if (options?.ttlSeconds !== undefined) {
        const now = BigInt(Math.floor(Date.now() / 1000));
        if (timestamp + BigInt(options.ttlSeconds) < now) {
          throw new DecryptionFailed('token has expired');
        }
      }

      const iv = data.subarray(9, 9 + IV_LENGTH);
      const ciphertextBytes = data.subarray(9 + IV_LENGTH, hmacStart);
      if (ciphertextBytes.length === 0 || ciphertextBytes.length % IV_LENGTH !== 0) {
        throw new DecryptionFailed('invalid ciphertext block length');
      }

      try {
        const decipher = createDecipheriv('aes-128-cbc', encryptionKey, iv);
        const plaintext = Buffer.concat([decipher.update(ciphertextBytes), decipher.final()]);
        return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
      } catch {
        throw new DecryptionFailed();
      }
    },

    fingerprint(plaintext: string): string {
      if (typeof plaintext !== 'string') {
        throw new TypeError('plaintext must be a string');
      }
      const chars = Array.from(plaintext);
      const tail = chars.length >= 4 ? chars.slice(-4).join('') : plaintext;
      return tail.padStart(4, '*');
    },
  };
}