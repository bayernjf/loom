import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('platform adapter candidate approve and reject', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const approvedId = randomUUID();
  const rejectedId = randomUUID();
  const keyId = randomUUID();
  const secret = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const auth = { authorization: `Bearer ${secret}` };
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, created_by)
       VALUES ($1, $2, 'ZZ Ops', $3::jsonb, $4, $5, 'test')`,
      [keyId, `zz-ops-${suffix}`, JSON.stringify(['operations']), hashKey(secret), secret.slice(0, 20)],
    );
    for (const id of [approvedId, rejectedId]) {
      await pool.query(
        `INSERT INTO platform_adapter_candidates
           (candidate_id, pws_snapshot_id, platform, slot_type, coalesce_slot_id, country,
            source, decision, reason, refs, missing, status, created_by)
         VALUES ($1, $2, 'tiktok', 'video', '', 'US', 'synthetic', 'no_go', 'reason', '[]'::jsonb, false, 'pending', 'ops')`,
        [id, id],
      );
    }
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1::varchar[])', [[approvedId, rejectedId]]);
    await pool.query('DELETE FROM platform_adapter_candidates WHERE candidate_id = ANY($1::varchar[])', [[approvedId, rejectedId]]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  it('requires an operations staff token and transitions pending candidates', async () => {
    const noToken = await app.inject({
      method: 'POST', url: `/api/admin/platform-adapter/candidates/${approvedId}/approve`,
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(noToken.statusCode).toBe(401);

    const approved = await app.inject({
      method: 'POST', url: `/api/admin/platform-adapter/candidates/${approvedId}/approve`,
      headers: auth, payload: { actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ candidate_id: approvedId, status: 'approved', approved_by: `zz-ops-${suffix}` });
    const again = await app.inject({
      method: 'POST', url: `/api/admin/platform-adapter/candidates/${approvedId}/approve`,
      headers: auth, payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(again.statusCode).toBe(404);

    const blankReason = await app.inject({
      method: 'POST', url: `/api/admin/platform-adapter/candidates/${rejectedId}/reject`,
      headers: auth, payload: { reason: '  ', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(blankReason.statusCode).toBe(422);
    expect(blankReason.json()).toEqual({ detail: 'reject reason is required' });

    const rejected = await app.inject({
      method: 'POST', url: `/api/admin/platform-adapter/candidates/${rejectedId}/reject`,
      headers: auth, payload: { reason: 'not useful', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json()).toMatchObject({ status: 'rejected', rejected_reason: 'not useful' });
    const audit = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE entity_id = ANY($1::varchar[]) ORDER BY action`,
      [[approvedId, rejectedId]],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['platform_adapter.approved', 'platform_adapter.rejected']);
    expect(audit.rows[0]?.detail).toMatchObject({ decision: 'no_go', advisory_only: true });
  });
});
