import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('PWS and FCW snapshot revoke routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-rev-${suffix}`;
  const intakeId = `zz-rev-int-${suffix}`;
  const psId = `zz-rev-ps-${suffix}`;
  const pwsId = randomUUID();
  const finalId = randomUUID();
  const snapshotId = randomUUID();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'approved', '{}'::jsonb)`, [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot)
       VALUES ($1, $2, $3, 'active', '{}'::jsonb)`, [psId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO pws_snapshots (pws_id, tenant_id, product_space_id, version, status, is_active,
                                  fingerprint, snapshot, readiness)
       VALUES ($1, $2, $3, '1.0', 'frozen', TRUE, 'fp', '{}'::jsonb, '{}'::jsonb)`,
      [pwsId, tenantId, psId],
    );
    await pool.query(
      `INSERT INTO final_content_whitelists
         (final_id, tenant_id, product_space_id, pws_id, pwc_id, pcp_id, csp_package_id,
          cstp_package_id, cep_package_id, platform, slot_id, goal, score_detail,
          guards, guards_passed, issued_by)
       VALUES ($1, $2, $3, $4, $5, $5, $5, $5, $5, 'xiaohongshu', $5, 'reach', '{}'::jsonb,
               '{}'::jsonb, TRUE, 'ops')`,
      [finalId, tenantId, psId, pwsId, randomUUID()],
    );
    await pool.query(
      `INSERT INTO fcw_snapshots
         (snapshot_id, final_id, tenant_id, product_space_id, version, status, is_active,
          platform, slot_id, goal, snapshot)
       VALUES ($1, $2, $3, $4, '1.0', 'frozen', TRUE, 'xiaohongshu', $5, 'reach', '{}'::jsonb)`,
      [snapshotId, finalId, tenantId, psId, randomUUID()],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM pws_freeze_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM fcw_freeze_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM fcw_snapshots WHERE snapshot_id = $1', [snapshotId]);
    await pool.query('DELETE FROM final_content_whitelists WHERE final_id = $1', [finalId]);
    await pool.query('DELETE FROM pws_snapshots WHERE pws_id = $1', [pwsId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  it('revokes active frozen snapshots with audit and blocks repeat revoke', async () => {
    const ops = { id: 'ops', roles: ['operations'] };
    const reviewer = { id: 'rev', roles: ['product_reviewer'] };
    const pws = await app.inject({
      method: 'POST', url: `/api/pws/${pwsId}/revoke`,
      payload: { reason: 'outdated', actor: ops },
    });
    expect(pws.statusCode).toBe(200);
    expect(pws.json()).toEqual(expect.objectContaining({
      pws_id: pwsId, status: 'revoked', is_active: false, revoked_by: 'ops', revoke_reason: 'outdated',
    }));
    const pwsAgain = await app.inject({
      method: 'POST', url: `/api/pws/${pwsId}/revoke`,
      payload: { reason: 'again', actor: ops },
    });
    expect(pwsAgain.statusCode).toBe(409);

    const forbidden = await app.inject({
      method: 'POST', url: `/api/admin/fcw/${finalId}/revoke`,
      payload: { reason: 'bad', actor: reviewer },
    });
    expect(forbidden.statusCode).toBe(403);
    const fcw = await app.inject({
      method: 'POST', url: `/api/admin/fcw/${finalId}/revoke`,
      payload: { reason: 'compliance issue', actor: ops },
    });
    expect(fcw.statusCode).toBe(200);
    expect(fcw.json()).toEqual(expect.objectContaining({
      snapshot_id: snapshotId, status: 'revoked', is_active: false,
      revoked_by: 'ops', revoke_reason: 'compliance issue',
    }));
    const logs = await pool.query<{ event: string }>(
      'SELECT event FROM fcw_freeze_logs WHERE final_id = $1', [finalId],
    );
    expect(logs.rows).toEqual([{ event: 'revoke' }]);
    const missing = await app.inject({
      method: 'POST', url: `/api/admin/fcw/${randomUUID()}/revoke`,
      payload: { reason: 'x', actor: ops },
    });
    expect(missing.statusCode).toBe(404);
  });
});
