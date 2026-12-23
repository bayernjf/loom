import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('client content approve and reject routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-cd-${suffix}`;
  const otherTenant = `zz-cd-other-${suffix}`;
  const tokenId = randomUUID();
  const secret = `loom_client_${randomBytes(24).toString('base64url')}`;
  const reviewId = randomUUID();
  const rejectId = randomUUID();
  const wrongStateId = randomUUID();
  const reviseId = randomUUID();
  const cappedId = randomUUID();
  const headers = { authorization: `Bearer ${secret}` };
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO client_access_tokens (token_id, tenant_id, client_name, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz-cd-client', $3, $4, 'active')`,
      [tokenId, tenantId, hashKey(secret), secret.slice(0, 12)],
    );
    for (const [id, status, regen] of [[reviewId, 'review', 0], [rejectId, 'review', 0], [wrongStateId, 'ready_for_publish', 0], [reviseId, 'review', 0], [cappedId, 'review', 3]] as const) {
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform, language, body, review_hits, status, regenerate_count)
         VALUES ($1, $2, $3, $4, 'sales', 'tiktok', 'en', 'body text', '[]'::jsonb, $5, $6)`,
        [id, tenantId, randomUUID(), randomUUID(), status, regen],
      );
    }
  });

  afterAll(async () => {
    await pool.query('DELETE FROM content_products WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM client_access_tokens WHERE token_id = $1', [tokenId]);
    await pool.end();
  });

  it('approves, rejects with required reason and scopes by tenant and state', async () => {
    const unauth = await app.inject({
      method: 'POST', url: `/api/content/${reviewId}/approve?tenant_id=${tenantId}`,
      payload: { actor: { id: 'x', roles: [] } },
    });
    expect(unauth.statusCode).toBe(401);

    const wrongTenant = await app.inject({
      method: 'POST', url: `/api/content/${reviewId}/approve?tenant_id=${otherTenant}`, headers,
      payload: { actor: { id: 'x', roles: [] } },
    });
    expect(wrongTenant.statusCode).toBe(401);

    const missing = await app.inject({
      method: 'POST', url: `/api/content/${randomUUID()}/approve?tenant_id=${tenantId}`, headers,
      payload: { actor: { id: 'x', roles: [] } },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'content not found' });

    const approved = await app.inject({
      method: 'POST', url: `/api/content/${reviewId}/approve?tenant_id=${tenantId}`, headers,
      payload: { actor: { id: 'x', roles: [] } },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ content_id: reviewId, status: 'ready_for_publish', body: 'body text' });

    const again = await app.inject({
      method: 'POST', url: `/api/content/${reviewId}/reject?tenant_id=${tenantId}`, headers,
      payload: { reason: 'bad', actor: { id: 'x', roles: [] } },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ detail: 'content state does not allow this operation' });

    const blank = await app.inject({
      method: 'POST', url: `/api/content/${rejectId}/reject?tenant_id=${tenantId}`, headers,
      payload: { reason: '   ', actor: { id: 'x', roles: [] } },
    });
    expect(blank.statusCode).toBe(422);
    expect(blank.json()).toEqual({ detail: 'reject requires a non-empty reason' });

    const rejected = await app.inject({
      method: 'POST', url: `/api/content/${rejectId}/reject?tenant_id=${tenantId}`, headers,
      payload: { reason: 'factual issue', actor: { id: 'x', roles: [] } },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json()).toMatchObject({ content_id: rejectId, status: 'rejected', reject_reason: 'factual issue' });

    const wrongState = await app.inject({
      method: 'POST', url: `/api/content/${wrongStateId}/approve?tenant_id=${tenantId}`, headers,
      payload: { actor: { id: 'x', roles: [] } },
    });
    expect(wrongState.statusCode).toBe(409);

    const revised = await app.inject({
      method: 'POST', url: `/api/content/${reviseId}/revise?tenant_id=${tenantId}`, headers,
      payload: { actor: { id: 'x', roles: [] } },
    });
    expect(revised.statusCode).toBe(200);
    expect(revised.json()).toMatchObject({ content_id: reviseId, status: 'revising' });

    const reviseAgain = await app.inject({
      method: 'POST', url: `/api/content/${reviseId}/revise?tenant_id=${tenantId}`, headers,
      payload: { actor: { id: 'x', roles: [] } },
    });
    expect(reviseAgain.statusCode).toBe(422);
    expect(reviseAgain.json()).toEqual({ detail: 'regenerate cap reached; reject or escalate to manual' });

    const capped = await app.inject({
      method: 'POST', url: `/api/content/${cappedId}/revise?tenant_id=${tenantId}`, headers,
      payload: { actor: { id: 'x', roles: [] } },
    });
    expect(capped.statusCode).toBe(422);

    const wrongStateRevise = await app.inject({
      method: 'POST', url: `/api/content/${wrongStateId}/revise?tenant_id=${tenantId}`, headers,
      payload: { actor: { id: 'x', roles: [] } },
    });
    expect(wrongStateRevise.statusCode).toBe(422);
  });
});
