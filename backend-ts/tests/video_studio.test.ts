import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ObjectStorage } from '../src/core/object_storage.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('video studio segments and original objects', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-vs-${suffix}`;
  const contentId = randomUUID();
  const otherContentId = randomUUID();
  const keyId = randomUUID();
  const staffId = `zz-vs-staff-${suffix}`;
  const token = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${token}` };
  const objects = new Map<string, Buffer>();
  const fakeS3 = {
    async send(command: PutObjectCommand | GetObjectCommand) {
      if (command instanceof PutObjectCommand) {
        const input = command.input;
        objects.set(String(input.Key), Buffer.from(String(input.Body)));
        return {};
      }
      const input = (command as GetObjectCommand).input;
      const data = objects.get(String(input.Key));
      if (!data) throw new Error('NoSuchKey');
      return { Body: Readable.from([data]), ContentType: 'video/mp4' };
    },
  };
  let app: FastifyInstance;
  let noStorageApp: FastifyInstance;
  let smallLimitApp: FastifyInstance;
  const createdIds: string[] = [];

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz video ops', '["operations"]'::jsonb, $3, $4, 'active')`,
      [keyId, staffId, hashKey(token), token.slice(0, 12)],
    );
    for (const [id, tenant, finalSuffix] of [
      [contentId, tenantId, 'a'],
      [otherContentId, `zz-vs-other-${suffix}`, 'b'],
    ] as const) {
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform, kind, language, body, review_hits, status)
         VALUES ($1, $2, $3, $4, 'sales', 'tiktok', 'video', 'en', 'ref://video/abc', '{}'::jsonb, 'review')`,
        [id, tenant, randomUUID(), `zz-fcw-${suffix}-${finalSuffix}`],
      );
    }
    app = buildApp({
      pool,
      staffAuthEnabled: false,
      objectStorage: new ObjectStorage({ s3Bucket: 'loom' }, fakeS3),
      s3Bucket: 'loom',
    });
    noStorageApp = buildApp({ pool, staffAuthEnabled: false, objectStorage: null });
    smallLimitApp = buildApp({
      pool,
      staffAuthEnabled: false,
      objectStorage: new ObjectStorage({ s3Bucket: 'loom' }, fakeS3),
      videoUploadMaxBytes: 4,
    });
    await app.ready();
    await noStorageApp.ready();
    await smallLimitApp.ready();
  });

  afterAll(async () => {
    await app?.close();
    await noStorageApp?.close();
    await smallLimitApp?.close();
    await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [createdIds]);
    await pool.query('DELETE FROM video_segments WHERE content_id = ANY($1)', [[contentId, otherContentId]]);
    await pool.query('DELETE FROM video_objects WHERE content_id = ANY($1)', [[contentId, otherContentId]]);
    await pool.query('DELETE FROM content_products WHERE content_id = ANY($1)', [[contentId, otherContentId]]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  it('creates, validates and updates segments with audit and script recheck', async () => {
    const unauthenticated = await app.inject({
      method: 'POST',
      url: `/api/admin/content/${contentId}/video-segments`,
      payload: { text: 'x', actor: { id: 'x', roles: ['operations'] } },
    });
    expect(unauthenticated.statusCode).toBe(401);

    const created = await app.inject({
      method: 'POST',
      url: `/api/admin/content/${contentId}/video-segments`,
      headers,
      payload: { type: 'hook', text: 'hook line', actor: { id: 'x', roles: [] } },
    });
    expect(created.statusCode).toBe(201);
    const segment = created.json() as Record<string, unknown>;
    createdIds.push(String(segment.segment_id));
    expect(segment).toMatchObject({ seq: 1, type: 'hook', text: 'hook line', created_by: staffId });

    const badType = await app.inject({
      method: 'POST',
      url: `/api/admin/content/${contentId}/video-segments`,
      headers,
      payload: { type: 'nope', text: 'x', actor: { id: 'x', roles: [] } },
    });
    expect(badType.statusCode).toBe(422);

    const blank = await app.inject({
      method: 'POST',
      url: `/api/admin/content/${contentId}/video-segments`,
      headers,
      payload: { text: '   ', actor: { id: 'x', roles: [] } },
    });
    expect(blank.statusCode).toBe(422);

    const missingContent = await app.inject({
      method: 'POST',
      url: '/api/admin/content/zz-missing/video-segments',
      headers,
      payload: { text: 'x', actor: { id: 'x', roles: [] } },
    });
    expect(missingContent.statusCode).toBe(404);

    const missingSegment = await app.inject({
      method: 'PUT',
      url: '/api/admin/video-segments/zz-missing',
      headers,
      payload: { seq: 2, actor: { id: 'x', roles: [] } },
    });
    expect(missingSegment.statusCode).toBe(404);

    const metadata = await app.inject({
      method: 'PUT',
      url: `/api/admin/video-segments/${String(segment.segment_id)}`,
      headers,
      payload: { start_ms: 0, end_ms: 1500, type: 'intro', actor: { id: 'x', roles: [] } },
    });
    expect(metadata.statusCode).toBe(200);
    expect(metadata.json()).toMatchObject({
      start_ms: 0,
      end_ms: 1500,
      type: 'intro',
      needs_regen: false,
      script_recheck: { content_id: contentId },
    });

    const textEdit = await app.inject({
      method: 'PUT',
      url: `/api/admin/video-segments/${String(segment.segment_id)}`,
      headers,
      payload: { text: 'rewritten line', actor: { id: 'x', roles: [] } },
    });
    expect(textEdit.statusCode).toBe(200);
    expect(textEdit.json()).toMatchObject({ text: 'rewritten line', needs_regen: true });

    const audits = await pool.query<{ action: string; actor_id: string; detail: Record<string, unknown> }>(
      `SELECT action, actor_id, detail FROM audit_logs
        WHERE entity_id = $1 ORDER BY created_at, id`,
      [segment.segment_id],
    );
    expect(audits.rows.map((row) => row.action)).toEqual([
      'video_segment.create',
      'video_segment.update',
      'video_segment.update',
    ]);
    expect(audits.rows[0]?.actor_id).toBe(staffId);
    expect(audits.rows[2]?.detail).toMatchObject({ needs_regen: true });
  });

  it('enforces query actor RBAC on video segment reads', async () => {
    const missing = await app.inject({
      method: 'GET',
      url: `/api/admin/content/${contentId}/video-segments`,
    });
    expect(missing.statusCode).toBe(422);
    const customer = await app.inject({
      method: 'GET',
      url: `/api/admin/content/${contentId}/video-segments?actor_id=c-1&roles=customer`,
    });
    expect(customer.statusCode).toBe(403);
    const admin = await app.inject({
      method: 'GET',
      url: `/api/admin/content/${contentId}/video-segments?actor_id=pa-1&roles=platform_admin`,
    });
    expect(admin.statusCode).toBe(200);
  });

  it('uploads, registers, lists and streams original video objects', async () => {
    const unconfigured = await noStorageApp.inject({
      method: 'POST',
      url: `/api/admin/content/${contentId}/video-objects?filename=clip.mp4`,
      headers: { ...headers, 'content-type': 'video/mp4' },
      payload: Buffer.from('fake-bytes'),
    });
    expect(unconfigured.statusCode).toBe(503);
    expect(unconfigured.json()).toEqual({ detail: 'object storage not configured' });

    const unsafe = await app.inject({
      method: 'POST',
      url: `/api/admin/content/${contentId}/video-objects?filename=${encodeURIComponent('../evil.mp4')}`,
      headers: { ...headers, 'content-type': 'video/mp4' },
      payload: Buffer.from('abc'),
    });
    expect(unsafe.statusCode).toBe(422);
    expect(unsafe.json()).toEqual({ detail: 'invalid filename' });

    const tooBig = await smallLimitApp.inject({
      method: 'POST',
      url: `/api/admin/content/${contentId}/video-objects?filename=clip.mp4`,
      headers: { ...headers, 'content-type': 'video/mp4' },
      payload: Buffer.from('x'.repeat(10)),
    });
    expect(tooBig.statusCode).toBe(413);

    const uploaded = await app.inject({
      method: 'POST',
      url: `/api/admin/content/${contentId}/video-objects?filename=clip.mp4`,
      headers: { ...headers, 'content-type': 'video/mp4' },
      payload: Buffer.from('fake-bytes'),
    });
    expect(uploaded.statusCode).toBe(201);
    const object = uploaded.json() as Record<string, unknown>;
    createdIds.push(String(object.object_id));
    expect(object).toMatchObject({
      content_id: contentId,
      bucket: 'loom',
      object_key: `originals/${contentId}/clip.mp4`,
      size_bytes: 10,
      content_type: 'video/mp4',
      source: 'upload',
      created_by: staffId,
    });

    const listed = await app.inject({
      method: 'GET',
      url: `/api/admin/content/${contentId}/video-objects?actor_id=ops-1&roles=operations`,
    });
    expect(listed.statusCode).toBe(200);
    expect((listed.json() as Array<Record<string, unknown>>).map((row) => row.object_id)).toEqual([
      object.object_id,
    ]);

    const streamed = await app.inject({
      method: 'GET',
      url: `/api/admin/video-objects/${String(object.object_id)}/stream?actor_id=ops-1&roles=operations`,
    });
    expect(streamed.statusCode).toBe(200);
    expect(streamed.body).toBe('fake-bytes');
    expect(String(streamed.headers['content-type'])).toContain('video/mp4');
    expect(String(streamed.headers['content-disposition'])).toContain('filename="clip.mp4"');

    const missing = await app.inject({
      method: 'GET',
      url: '/api/admin/video-objects/zz-missing/stream?actor_id=ops-1&roles=operations',
    });
    expect(missing.statusCode).toBe(404);

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE entity_id = $1`,
      [object.object_id],
    );
    expect(audits.rows[0]).toMatchObject({
      action: 'video_object.register',
      detail: { bucket: 'loom', source: 'upload' },
    });
  });
});
