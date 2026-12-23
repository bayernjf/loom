import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('PWC gate, hot mark and archive actions', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-pwct-${suffix}`;
  const intakeId = `zz-pwci-${suffix}`;
  const psId = `zz-pwcp-${suffix}`;
  const pApprove = randomUUID();
  const pReject = randomUUID();
  const pArchive = randomUUID();
  const pReady = randomUUID();
  const ids = [pApprove, pReject, pArchive, pReady];
  let app: ReturnType<typeof buildApp>;

  const insertPwc = async (id: string, status: string, gateStatus: string, isHot = false) => {
    await pool.query(
      `INSERT INTO condition_packages
         (pwc_id, tenant_id, product_space_id, goals, strategy_refs, structure_refs,
          expression_refs, compliance_result, score, score_detail, score_incomplete,
          source, is_backup, gate_status, status, usage_count, high_reuse, is_hot)
       VALUES ($1, $2, $3, '["sales"]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
               '{}'::jsonb, 0.8, '{}'::jsonb, false, 'funnel', false, $4, $5, 0, false, $6)`,
      [id, tenantId, psId, gateStatus, status, isHot],
    );
  };

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'submitted', '{}'::jsonb)`, [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot)
       VALUES ($1, $2, $3, 'modeling', '{}'::jsonb)`, [psId, tenantId, intakeId],
    );
    await insertPwc(pApprove, 'pending_gate', 'pending');
    await insertPwc(pReject, 'pending_gate', 'pending');
    await insertPwc(pArchive, 'pending_gate', 'pending');
    await insertPwc(pReady, 'ready', 'approved');
    await pool.query(
      `INSERT INTO pwc_pool_configs (product_space_id, capacity, target_platforms)
       VALUES ($1, 1, '[]'::jsonb)`, [psId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM condition_packages WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM pwc_pool_configs WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  const post = (url: string, payload: Record<string, unknown>) => app.inject({ method: 'POST', url, payload });

  it('enforces gate roles, capacity, hot marking and archive', async () => {
    const ops = { id: 'ops', roles: ['operations'] };
    const reviewer = { id: 'rev', roles: ['product_reviewer'] };

    const forbidden = await post(`/api/pwcs/${pApprove}/gate`, { decision: 'approve', actor: ops });
    expect(forbidden.statusCode).toBe(403);
    const full = await post(`/api/pwcs/${pApprove}/gate`, { decision: 'approve', actor: reviewer });
    expect(full.statusCode).toBe(409);
    expect(full.json()).toEqual({ detail: 'ready pool holds 1, capacity 1 (Q27)' });
    await pool.query('DELETE FROM pwc_pool_configs WHERE product_space_id = $1', [psId]);
    const approved = await post(`/api/pwcs/${pApprove}/gate`, { decision: 'approve', actor: reviewer });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ pwc_id: pApprove, gate_status: 'approved', status: 'ready', combo_atom_ids: [] });
    const repeat = await post(`/api/pwcs/${pApprove}/gate`, { decision: 'approve', actor: reviewer });
    expect(repeat.statusCode).toBe(409);

    const rejected = await post(`/api/pwcs/${pReject}/gate`, {
      decision: 'reject', reason: 'low diversity', actor: reviewer,
    });
    expect(rejected.json()).toMatchObject({ status: 'archived', reject_reason: 'low diversity' });

    expect((await post(`/api/pwcs/${pArchive}/hot`, { is_hot: true, actor: reviewer })).statusCode).toBe(403);
    const hot = await post(`/api/pwcs/${pArchive}/hot`, { is_hot: true, actor: ops });
    expect(hot.json()).toEqual({ pwc_id: pArchive, is_hot: true });
    const hotRow = await pool.query<{ is_hot: boolean; hot_at: Date | null }>(
      'SELECT is_hot, hot_at FROM condition_packages WHERE pwc_id = $1', [pArchive],
    );
    expect(hotRow.rows[0]?.is_hot).toBe(true);
    expect(hotRow.rows[0]?.hot_at).toBeTruthy();
    expect((await post(`/api/pwcs/${pArchive}/archive`, { actor: reviewer })).statusCode).toBe(403);
    const archived = await post(`/api/pwcs/${pArchive}/archive`, { actor: ops });
    expect(archived.json()).toEqual({ pwc_id: pArchive, status: 'archived' });
    expect((await post(`/api/pwcs/${pArchive}/archive`, { actor: ops })).statusCode).toBe(409);
    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = ANY($1::varchar[]) ORDER BY created_at`, [ids],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['pwc.approve', 'pwc.reject', 'pwc.hot_mark', 'pwc.archive']);
  });
});
