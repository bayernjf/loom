import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('legacy content candidate review route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const keyId = randomUUID();
  const secret = `loom_${randomBytes(24).toString('base64url')}`;
  const candidateId = randomUUID();
  const modifiedId = randomUUID();
  const rejectedId = randomUUID();
  const headers = { authorization: `Bearer ${secret}` };
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO agent_api_keys (key_id, name, key_hash, key_prefix, status)
       VALUES ($1, 'content-review-test', $2, $3, 'active')`,
      [keyId, hashKey(secret), secret.slice(0, 12)],
    );
    for (const id of [candidateId, modifiedId, rejectedId]) {
      await pool.query(
        `INSERT INTO content_candidates
           (candidate_id, product_id, channel, content_type, body, evidence_refs, status)
         VALUES ($1, 'prod-1', 'douyin', 'post', '{"title":"draft"}'::jsonb, '["e1"]'::jsonb, 'pending_review')`,
        [id],
      );
    }
  });

  afterAll(async () => {
    await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [[candidateId, modifiedId, rejectedId]]);
    await pool.query('DELETE FROM content_candidates WHERE candidate_id = ANY($1)', [[candidateId, modifiedId, rejectedId]]);
    await pool.query('DELETE FROM agent_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  it('enforces agent key, confirms, modifies, rejects and records audit', async () => {
    const unauth = await app.inject({
      method: 'POST', url: `/api/v1/content/${candidateId}/review`,
      payload: { decision: 'confirmed', actor: { id: 'reviewer-1', roles: [] } },
    });
    expect(unauth.statusCode).toBe(401);

    const missing = await app.inject({
      method: 'POST', url: `/api/v1/content/${randomUUID()}/review`, headers,
      payload: { decision: 'confirmed', actor: { id: 'reviewer-1', roles: [] } },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'content candidate not found' });

    const invalidModified = await app.inject({
      method: 'POST', url: `/api/v1/content/${candidateId}/review`, headers,
      payload: { decision: 'modified', actor: { id: 'reviewer-1', roles: [] } },
    });
    expect(invalidModified.statusCode).toBe(422);
    expect(invalidModified.json()).toEqual({ detail: 'decision=modified requires a replacement final_body' });

    const confirmed = await app.inject({
      method: 'POST', url: `/api/v1/content/${candidateId}/review`, headers,
      payload: { decision: 'confirmed', note: 'ok', actor: { id: 'reviewer-1', roles: [] } },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json()).toMatchObject({
      candidate_id: candidateId, status: 'confirmed', final_body: { title: 'draft' },
      review_note: 'ok', reviewed_by: 'reviewer-1',
    });
    expect(confirmed.json().reviewed_at).toBeTruthy();

    const again = await app.inject({
      method: 'POST', url: `/api/v1/content/${candidateId}/review`, headers,
      payload: { decision: 'rejected', actor: { id: 'reviewer-1', roles: [] } },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ detail: 'candidate is confirmed, only pending_review accepts decisions' });

    const modified = await app.inject({
      method: 'POST', url: `/api/v1/content/${modifiedId}/review`, headers,
      payload: { decision: 'modified', final_body: { title: 'final' }, actor: { id: 'reviewer-2', roles: [] } },
    });
    expect(modified.statusCode).toBe(200);
    expect(modified.json()).toMatchObject({ status: 'modified', final_body: { title: 'final' }, reviewed_by: 'reviewer-2' });

    const rejected = await app.inject({
      method: 'POST', url: `/api/v1/content/${rejectedId}/review`, headers,
      payload: { decision: 'rejected', note: 'no', actor: { id: 'reviewer-3', roles: [] } },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json()).toMatchObject({ status: 'rejected', final_body: null, review_note: 'no' });

    const audits = await pool.query<{ action: string; actor_id: string; tenant_id: string }>(
      `SELECT action, actor_id, tenant_id FROM audit_logs WHERE entity_id = ANY($1) ORDER BY created_at`,
      [[candidateId, modifiedId, rejectedId]],
    );
    expect(audits.rows).toEqual([
      { action: 'content_base.candidate_confirmed', actor_id: 'reviewer-1', tenant_id: 'default' },
      { action: 'content_base.candidate_modified', actor_id: 'reviewer-2', tenant_id: 'default' },
      { action: 'content_base.candidate_rejected', actor_id: 'reviewer-3', tenant_id: 'default' },
    ]);
  });
});
