import { Readable } from 'node:stream';

import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import type { AppConfig } from '../config.js';
import { AppError } from '../errors.js';

export interface StoredObject {
  body: Readable;
  contentType: string | null;
}

export interface S3Sender {
  send(command: PutObjectCommand | GetObjectCommand): Promise<unknown>;
}

export class ObjectStorage {
  private readonly client: S3Sender;

  constructor(
    private readonly config: Pick<AppConfig, 's3Bucket'>,
    client?: S3Sender,
  ) {
    if (client) {
      this.client = client;
    } else {
      throw new AppError(503, 'object storage not configured');
    }
  }

  async putObject(key: string, body: Uint8Array, contentType: string): Promise<void> {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.config.s3Bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
    } catch {
      throw new AppError(502, 'object storage error');
    }
  }

  async getObject(key: string): Promise<StoredObject> {
    let response: unknown;
    try {
      response = await this.client.send(
        new GetObjectCommand({ Bucket: this.config.s3Bucket, Key: key }),
      );
    } catch {
      throw new AppError(502, 'object storage error');
    }

    const payload = response as { Body?: unknown; ContentType?: string } | null;
    const body = toNodeReadable(payload?.Body);
    if (!body) throw new AppError(502, 'object storage error');
    return { body, contentType: payload?.ContentType ?? null };
  }
}

function toNodeReadable(body: unknown): Readable | null {
  if (body instanceof Readable) return body;
  if (body && typeof body === 'object' && 'transformToWebStream' in body) {
    const stream = (body as { transformToWebStream(): ReadableStream<Uint8Array> }).transformToWebStream();
    return Readable.fromWeb(stream as never);
  }
  if (typeof body === 'string' || body instanceof Uint8Array) {
    return Readable.from(body instanceof Uint8Array ? [Buffer.from(body)] : [body]);
  }
  return null;
}

/**
 * Mirrors Python `_s3_client()`: absent LOOM_S3_ENDPOINT_URL means the object
 * storage surface is unavailable (HTTP 503), not a startup failure.
 */
export function createObjectStorage(
  config: AppConfig,
  client?: S3Sender,
): ObjectStorage | null {
  if (!config.s3EndpointUrl) return null;
  if (client) return new ObjectStorage(config, client);
  const credentials =
    config.awsAccessKeyId && config.awsSecretAccessKey
      ? { accessKeyId: config.awsAccessKeyId, secretAccessKey: config.awsSecretAccessKey }
      : null;
  const sdkClient = new S3Client({
    endpoint: config.s3EndpointUrl,
    region: 'us-east-1',
    forcePathStyle: true,
    ...(credentials ? { credentials } : {}),
  });
  return new ObjectStorage(config, sdkClient as S3Sender);
}
