import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config.js';
import { createObjectStorage, ObjectStorage, type S3Sender } from '../src/core/object_storage.js';
import { parsePgVector, toPgVector } from '../src/core/pgvector.js';

class FakeS3 implements S3Sender {
  calls: unknown[] = [];
  constructor(private readonly response?: unknown) {}
  async send(command: unknown): Promise<unknown> {
    this.calls.push(command);
    if (command?.constructor?.name === 'GetObjectCommand') {
      if (this.response instanceof Error) throw this.response;
      return this.response;
    }
    if (this.response instanceof Error) throw this.response;
    return {};
  }
}

describe('object storage compatibility wrapper', () => {
  it('is unavailable when LOOM_S3_ENDPOINT_URL is empty', () => {
    const config = loadConfig({});
    expect(createObjectStorage(config)).toBeNull();
  });

  it('puts and streams objects with bucket/key metadata', async () => {
    const fake = new FakeS3({ Body: Readable.from([Buffer.from('hello')]), ContentType: 'video/mp4' });
    const storage = createObjectStorage(loadConfig({ LOOM_S3_ENDPOINT_URL: 'http://minio:9000', LOOM_S3_BUCKET: 'loom-test' }), fake)!;
    await storage.putObject('originals/c1/a.mp4', new Uint8Array([1, 2]), 'video/mp4');
    const object = await storage.getObject('originals/c1/a.mp4');
    expect(object.contentType).toBe('video/mp4');
    const chunks: Buffer[] = [];
    for await (const chunk of object.body) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString()).toBe('hello');
    expect(fake.calls).toHaveLength(2);
  });

  it('maps upstream failures to 502 and stores errors do not leak', async () => {
    const storage = new ObjectStorage({ s3Bucket: 'loom' }, new FakeS3(new Error('secret-access-key')));
    await expect(storage.putObject('k', new Uint8Array([1]), 'text/plain')).rejects.toMatchObject({
      statusCode: 502,
      detail: 'object storage error',
    });
  });
});

describe('pgvector literal helpers', () => {
  it('round-trips finite vectors', () => {
    expect(toPgVector([0.1, -2, 3.5])).toBe('[0.1,-2,3.5]');
    expect(parsePgVector('[0.1, -2, 3.5]')).toEqual([0.1, -2, 3.5]);
  });

  it('rejects empty/non-finite/malformed values', () => {
    expect(() => toPgVector([])).toThrow();
    expect(() => toPgVector([1, Number.NaN])).toThrow();
    expect(() => parsePgVector('1,2')).toThrow();
    expect(() => parsePgVector('[1,x]')).toThrow();
  });
});
