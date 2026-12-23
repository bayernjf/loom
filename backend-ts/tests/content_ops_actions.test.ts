import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('content discard and publish-info staff routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-co-${suffix}`;
  const keyId = randomUUID();
  const staffId = `zz-co-staff-${suffix}`;
  const token = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${token}` };
  const reviewId = randomUUID();
  const readyId = randomUUID();
  const rejectedId = randomUUID();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz content ops', '["operations"]'::jsonb, $3, $4, 'active')`,
      [keyId, staffId, hashKey(token), token.slice(0, 12)],
    );
    for (const [id, status, finalId] of [[reviewId, 'review', randomUUID()], [readyId, 'ready_for_publish', randomUUID()], [rejectedId, 'ready_for_publish', randomUUID()]]) {
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform, language, body, review_hits, status)
         VALUES ($1, $2, $3, $4, 'sales', 'tiktok', 'en', 'body text', '[]'::jsonb, $5)`,
        [id, tenantId, randomUUID(), finalId, status],
      );
    }
  });

  afterAll(async () => {
    await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [[reviewId, rejectedId]]);
    await pool.query('DELETE FROM content_products WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  it('requires verified operations token then discards and backfills publish info with audit', async () => {
    const unverified = await app.inject({
      method: 'POST', url: `/api/content/${reviewId}/discard`,
      payload: { reason: 'low quality', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(unverified.statusCode).toBe(401);

    const missing = await app.inject({
      method: 'POST', url: `/api/content/${randomUUID()}/discard`, headers,
      payload: { reason: 'low quality', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(missing.statusCode).toBe(404);

    const readyDiscard = await app.inject({
      method: 'POST', url: `/api/content/${readyId}/discard`, headers,
      payload: { reason: 'x', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(readyDiscard.statusCode).toBe(409);
    expect(readyDiscard.json()).toEqual({ detail: 'content state does not allow discard' });

    const blankReason = await app.inject({
      method: 'POST', url: `/api/content/${reviewId}/discard`, headers,
      payload: { reason: '   ', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(blankReason.statusCode).toBe(422);

    const discarded = await app.inject({
      method: 'POST', url: `/api/content/${reviewId}/discard`, headers,
      payload: { reason: 'low quality', actor: { id: 'declared', roles: [] } },
    });
    expect(discarded.statusCode).toBe(200);
    expect(discarded.json()).toMatchObject({ content_id: reviewId, status: 'discarded', discard_reason: 'low quality' });

    const publishReady = await app.inject({
      method: 'PUT', url: `/api/admin/content/${reviewId}/publish-info`, headers,
      payload: { url: 'https://example.com/1', actor: { id: 'declared', roles: [] } },
    });
    expect(publishReady.statusCode).toBe(409);
    expect(publishReady.json()).toEqual({ detail: 'publish info only accepted for ready-to-publish content' });

    const blankUrl = await app.inject({
      method: 'PUT', url: `/api/admin/content/${readyId}/publish-info`, headers,
      payload: { url: '   ', actor: { id: 'declared', roles: [] } },
    });
    expect(blankUrl.statusCode).toBe(422);
    expect(blankUrl.json()).toEqual({ detail: 'publish url must not be empty' });

    const published = await app.inject({
      method: 'PUT', url: `/api/admin/content/${readyId}/publish-info`, headers,
      payload: { url: '  https://example.com/p/1  ', platform_post_id: ' post-1 ', actor: { id: 'declared', roles: [] } },
    });
    expect(published.statusCode).toBe(200);
    expect(published.json()).toMatchObject({
      content_id: readyId, status: 'ready_for_publish', published_url: 'https://example.com/p/1', platform_post_id: 'post-1',
    });
    expect(published.json().published_at).toBeTruthy();

    const updated = await app.inject({
      method: 'PUT', url: `/api/admin/content/${readyId}/publish-info`, headers,
      payload: { url: 'https://example.com/p/2', platform_post_id: '', actor: { id: 'declared', roles: [] } },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({ published_url: 'https://example.com/p/2', platform_post_id: null });

    const audits = await pool.query<{ action: string; actor_id: string; actor_roles: unknown; detail: Record<string, unknown> }>(
      `SELECT action, actor_id, actor_roles, detail FROM audit_logs WHERE entity_id = ANY($1) ORDER BY created_at, id`,
      [[reviewId, readyId]],
    );
    expect(audits.rows.map((r) => r.action)).toEqual(['content.discarded', 'content.publish_info_set', 'content.publish_info_set']);
    expect(audits.rows[0]).toMatchObject({ actor_id: staffId, detail: { reason: 'low quality' } });
    expect(audits.rows[1]).toMatchObject({ actor_id: staffId, detail: { url: 'https://example.com/p/1', platform_post_id: 'post-1' } });
  });
});
