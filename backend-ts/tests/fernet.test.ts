import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createFernetCipher, DecryptionFailed } from '../src/core/model_registry/crypto.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(resolve(here, 'fixtures/fernet-python.json'), 'utf8'),
) as {
  masterKey: string;
  plaintext: string;
  pythonMasterKeyToken: string;
  directFernetKey: string;
  directFernetPlaintext: string;
  directFernetToken: string;
};

describe('Fernet compatibility (Python cryptography oracle)', () => {
  it('decrypts a Python token produced from Loom passphrase derivation', () => {
    const cipher = createFernetCipher(fixture.masterKey);
    expect(cipher.decrypt(fixture.pythonMasterKeyToken)).toBe(fixture.plaintext);
    expect(cipher.decrypt(Buffer.from(fixture.pythonMasterKeyToken, 'utf8'))).toBe(
      fixture.plaintext,
    );
  });

  it('decrypts a Python token when LOOM_MASTER_KEY is already a Fernet key', () => {
    const cipher = createFernetCipher(fixture.directFernetKey);
    expect(cipher.decrypt(fixture.directFernetToken)).toBe(fixture.directFernetPlaintext);
  });

  it('accepts a standard-base64 Fernet key like Python urlsafe_b64decode', () => {
    const standardKey = Buffer.from(fixture.directFernetKey, 'base64url').toString('base64');
    const cipher = createFernetCipher(standardKey);
    expect(cipher.decrypt(fixture.directFernetToken)).toBe(fixture.directFernetPlaintext);
  });

  it('round-trips TS encrypt -> TS decrypt and matches Python plaintext', () => {
    const cipher = createFernetCipher(fixture.masterKey);
    const token = cipher.encrypt(fixture.plaintext);
    expect(token.startsWith('gAAAAA')).toBe(true);
    expect(cipher.decrypt(token)).toBe(fixture.plaintext);
  });

  it('TS encrypt -> Python decrypt succeeds', () => {
    const pythonBin = resolve(here, '../../backend/.venv/bin/python');
    if (!existsSync(pythonBin)) return;

    const cipher = createFernetCipher(fixture.masterKey);
    const token = cipher.encrypt(fixture.plaintext);
    const pythonScript = [
      'import base64, hashlib, sys',
      'from cryptography.fernet import Fernet',
      'raw, token = sys.argv[1], sys.argv[2]',
      'try:',
      '    Fernet(raw.encode())',
      '    key = raw.encode()',
      'except Exception:',
      '    key = base64.urlsafe_b64encode(hashlib.sha256(raw.encode()).digest())',
      "print(Fernet(key).decrypt(token.encode()).decode())",
    ].join('\n');
    const out = execFileSync(pythonBin, ['-c', pythonScript, fixture.masterKey, token], {
      encoding: 'utf8',
    });
    expect(out.trim()).toBe(fixture.plaintext);
  });

  it('rejects a wrong master key', () => {
    const cipher = createFernetCipher('a-different-master-key');
    expect(() => cipher.decrypt(fixture.pythonMasterKeyToken)).toThrow(DecryptionFailed);
  });

  it('rejects a tampered token before decryption', () => {
    const token = fixture.pythonMasterKeyToken;
    const idx = 20;
    const replacement = token[idx] === 'A' ? 'B' : 'A';
    const tampered = `${token.slice(0, idx)}${replacement}${token.slice(idx + 1)}`;
    const cipher = createFernetCipher(fixture.masterKey);
    expect(() => cipher.decrypt(tampered)).toThrow(DecryptionFailed);
  });

  it('rejects malformed tokens', () => {
    const cipher = createFernetCipher(fixture.masterKey);
    expect(() => cipher.decrypt('not-a-token')).toThrow(DecryptionFailed);
    expect(() => cipher.decrypt('')).toThrow(DecryptionFailed);
  });

  it('honours the optional ttl check', () => {
    const cipher = createFernetCipher(fixture.masterKey);
    const token = cipher.encrypt(fixture.plaintext);
    expect(cipher.decrypt(token, { ttlSeconds: 60 })).toBe(fixture.plaintext);
    expect(() => cipher.decrypt(token, { ttlSeconds: -1 })).toThrow(DecryptionFailed);
  });

  it('matches fingerprint semantics', () => {
    const cipher = createFernetCipher(fixture.masterKey);
    expect(cipher.fingerprint(fixture.plaintext)).toBe('1234');
    expect(cipher.fingerprint('ab')).toBe('**ab');
  });
});