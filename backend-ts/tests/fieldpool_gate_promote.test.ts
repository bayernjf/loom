import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('field pool gate, dimension restore and G2 promotion', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-fp-${suffix}`;
  const intakeA = `zz-fp-intake-a-${suffix}`;
  const intakeB = `zz-fp-intake-b-${suffix}`;
  const psA = `zz-fp-ps-a-${suffix}`;
  const psB = `zz-fp-ps-b-${suffix}`;
  const poolA = randomUUID();
  const poolB = randomUUID();
  const dimIds = [randomUUID(), randomUUID(), randomUUID()];
  const candidateId = randomUUID();
  const g2Fid = `zz-fid-${suffix}`;
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    for (const [intake, ps] of [[intakeA, psA], [intakeB, psB]] as const) {
      await pool.query(
        `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
         VALUES ($1, $2, 'submitted', '{"product_name":"FP Test"}'::jsonb)`,
        [intake, tenantId],
      );
      await pool.query(
        `INSERT INTO product_spaces
           (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot)
         VALUES ($1, $2, $3, 'modeling', '{}'::jsonb)`,
        [ps, tenantId, intake],
      );
    }
    await pool.query(
      `INSERT INTO field_pools
         (pool_id, tenant_id, product_space_id, gate, compliant, violations,
          target_atom_min, target_atom_max, submitted_by)
       VALUES ($1, $2, $3, 'pending_gate', FALSE, '["below_min"]'::jsonb, 15, 30, 'ops'),
              ($4, $2, $5, 'pending_gate', TRUE, '[]'::jsonb, 15, 30, 'ops')`,
      [poolA, tenantId, psA, poolB, psB],
    );
    const dims: Array<[string, string, string, number, string, string, number, string | null]> = [
      [dimIds[0]!, poolA, 'product_attribute', 0.95, 'selected', 'Field A', 1, null],
      [dimIds[1]!, poolA, 'risk_control', 0.9, 'selected', 'Field B', 2, null],
      [dimIds[2]!, poolA, 'product_attribute', 0.8, 'backup', 'Field C', 3, candidateId],
    ];
    for (const [id, pid, role, conf, status, name, sort, cand] of dims) {
      await pool.query(
        `INSERT INTO fp_dimensions
           (dimension_id, pool_id, role, source_route, source_ref, field_name, confidence,
            needs_detail, dup, status, sort_order, candidate_id)
         VALUES ($1, $2, $3, 'user_input', 'ref', $4, $5, FALSE, FALSE, $6, $7, $8)`,
        [id, pid, role, name, conf, status, sort, cand],
      );
    }
    await pool.query(
      `INSERT INTO g2_field_candidates
         (candidate_id, tenant_id, field_name, source_layer, dup, status)
       VALUES ($1, $2, 'Field C', 'product', FALSE, 'pending_review')`,
      [candidateId, tenantId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('UPDATE fp_dimensions SET candidate_id = NULL WHERE pool_id = $1', [poolA]);
    await pool.query('DELETE FROM fp_dimensions WHERE pool_id = ANY($1)', [[poolA, poolB]]);
    await pool.query('DELETE FROM field_pools WHERE pool_id = ANY($1)', [[poolA, poolB]]);
    await pool.query('DELETE FROM g2_fields WHERE fid = $1', [g2Fid]);
    await pool.query('DELETE FROM g2_field_candidates WHERE candidate_id = $1', [candidateId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = ANY($1)', [[psA, psB]]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = ANY($1)', [[intakeA, intakeB]]);
    await pool.end();
  });

  it('enforces gate roles and decisions, restoring a backup dimension before approval', async () => {
    const reviewer = { id: 'rev', roles: ['product_reviewer'] };
    const ops = { id: 'ops', roles: ['operations'] };
    const gate = (decision: string, actor: { id: string; roles: string[] }, reason?: string) =>
      app.inject({
        method: 'POST', url: `/api/field-pools/${poolA}/gate`,
        payload: { decision, reason, actor },
      });

    expect((await gate('approve', ops)).statusCode).toBe(403);
    const nonCompliant = await gate('approve', reviewer);
    expect(nonCompliant.statusCode).toBe(409);
    expect(nonCompliant.json()).toEqual({ detail: "non-compliant plan must be fixed before approval: ['below_min']" });

    const restore = await app.inject({
      method: 'POST', url: `/api/field-pools/${poolA}/dimensions/${dimIds[2]}/restore`,
      payload: { actor: ops },
    });
    expect(restore.statusCode).toBe(200);
    const restored = restore.json() as { compliant: boolean; violations: string[]; dimensions: Array<{ dimension_id: string; status: string }> };
    expect(restored.compliant).toBe(true);
    expect(restored.violations).toEqual([]);
    expect(restored.dimensions.find((d) => d.dimension_id === dimIds[2])?.status).toBe('selected');

    const again = await app.inject({
      method: 'POST', url: `/api/field-pools/${poolA}/dimensions/${dimIds[2]}/restore`,
      payload: { actor: ops },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ detail: 'dimension is not in backup' });

    const rejected = await gate('reject', reviewer, 'needs tighter scope');
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json()).toEqual(expect.objectContaining({
      gate: 'rejected', reject_reason: 'needs tighter scope', compliant: true,
    }));
    const closed = await gate('approve', reviewer);
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toEqual({ detail: 'FieldPool is rejected' });

    const approved = await app.inject({
      method: 'POST', url: `/api/field-pools/${poolB}/gate`,
      payload: { decision: 'approve', actor: reviewer },
    });
    expect(approved.statusCode).toBe(200);
    expect((approved.json() as { gate: string }).gate).toBe('approved');
    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE tenant_id = $1 AND action LIKE 'fp.%' ORDER BY action`,
      [tenantId],
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'fp.dimension_restore', 'fp.gate_approve', 'fp.gate_reject',
    ]);
  });

  it('promotes a G2 candidate and backfills linked dimensions', async () => {
    const actor = { id: 'dict', roles: ['dictionary_admin'] };
    const forbidden = await app.inject({
      method: 'POST', url: `/api/admin/g2-candidates/${candidateId}/promote`,
      payload: { fid: g2Fid, actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(forbidden.statusCode).toBe(403);

    const promoted = await app.inject({
      method: 'POST', url: `/api/admin/g2-candidates/${candidateId}/promote`,
      payload: { fid: g2Fid, actor },
    });
    expect(promoted.statusCode).toBe(200);
    expect(promoted.json()).toEqual({ fid: g2Fid, cat: 'extension', field_name: 'Field C' });
    const dim = await pool.query<{ fid: string | null }>(
      'SELECT fid FROM fp_dimensions WHERE dimension_id = $1', [dimIds[2]],
    );
    expect(dim.rows[0]?.fid).toBe(g2Fid);

    const again = await app.inject({
      method: 'POST', url: `/api/admin/g2-candidates/${candidateId}/promote`,
      payload: { fid: g2Fid, actor },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ detail: 'candidate already promoted' });
  });
});
