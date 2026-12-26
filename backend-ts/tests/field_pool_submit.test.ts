import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('field pool submit route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-fp-${suffix}`;
  const intakeIds: string[] = [];
  const psIds: string[] = [];
  const poolIds: string[] = [];
  const fidA = `zzf${suffix}a`;
  const fidB = `zzf${suffix}b`;
  const route = `zz_route_${suffix}`;
  let app: FastifyInstance;

  async function seedSpace(sensitive = false) {
    const intakeId = randomUUID();
    const psId = randomUUID();
    intakeIds.push(intakeId);
    psIds.push(psId);
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'submitted', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot, sensitive_industry)
       VALUES ($1, $2, $3, 'modeling', '{}'::jsonb, $4)`,
      [psId, tenantId, intakeId, sensitive],
    );
    return psId;
  }

  function dim(index: number, extra: Record<string, unknown> = {}) {
    return {
      field_name: `维度${index}-${suffix}`,
      role: 'product_attribute',
      source_route: route,
      confidence: 0.9,
      source_ref: `ref-${index}`,
      ...extra,
    };
  }

  async function submit(psId: string, payload: Record<string, unknown>) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${psId}/field-pools`,
      payload: { actor: { id: 'ops-1', roles: ['operations'] }, ...payload },
    });
    const body = response.json() as Record<string, unknown>;
    if (typeof body.pool_id === 'string') poolIds.push(body.pool_id);
    return { response, body };
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO fp_source_routes (route, name, enabled, sort_order)
       VALUES ($1, 'zz test route', TRUE, 99)
       ON CONFLICT (route) DO UPDATE SET enabled = TRUE`,
      [route],
    );
    await pool.query(
      `INSERT INTO g2_fields (fid, cat, field_name, status)
       VALUES ($1, 'common', 'zz field a', 'active'), ($2, 'selling', 'zz field b', 'active')
       ON CONFLICT (fid) DO NOTHING`,
      [fidA, fidB],
    );
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM g2_field_candidates WHERE tenant_id = $1', [tenantId]);
    if (poolIds.length) {
      await pool.query('DELETE FROM fp_dimensions WHERE pool_id = ANY($1)', [poolIds]);
      await pool.query('DELETE FROM field_pools WHERE pool_id = ANY($1)', [poolIds]);
    }
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = ANY($1)', [psIds]);
    await pool.query(
      'DELETE FROM product_intake_applications WHERE intake_id = ANY($1)',
      [intakeIds],
    );
    await pool.query('DELETE FROM fp_source_routes WHERE route = $1', [route]);
    await pool.query('DELETE FROM g2_fields WHERE fid = ANY($1)', [[fidA, fidB]]);
    await pool.end();
  });

  it('submits a compliant plan, creates candidates and persists dimensions', async () => {
    const psId = await seedSpace();
    const { response, body } = await submit(psId, {
      dimensions: [dim(1, { fid: fidA }), dim(2, { fid: fidB }), dim(3)],
    });
    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({ gate: 'pending_gate', compliant: true, violations: [] });
    const dimensions = body.dimensions as Array<Record<string, unknown>>;
    expect(dimensions).toHaveLength(3);
    const newDim = dimensions.find((item) => item.field_name === `维度3-${suffix}`)!;
    expect(newDim.fid).toBeNull();
    expect(newDim.candidate_id).not.toBeNull();
    expect(newDim.needs_detail).toBe(false);
    const candidates = await pool.query(
      `SELECT candidate_id, status FROM g2_field_candidates WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(candidates.rows).toHaveLength(1);
    expect(candidates.rows[0]!.status).toBe('pending_gate');
    const todos = await pool.query(
      `SELECT todo_type, assignee_role FROM ops_todos WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(todos.rows[0]).toMatchObject({
      todo_type: 'field_candidate_gate',
      assignee_role: 'dictionary_admin',
    });
    const audit = await pool.query(
      `SELECT 1 FROM audit_logs WHERE action = 'fp.plan_submit' AND tenant_id = $1`,
      [tenantId],
    );
    expect(audit.rowCount).toBe(1);

    const resubmit = await submit(psId, { dimensions: [dim(1), dim(2), dim(3)] });
    expect(resubmit.response.statusCode).toBe(409);
  });

  it('validates roles/routes/evidence/fids, sensitivity and top-8 truncation', async () => {
    const psId = await seedSpace();
    const invalid = await submit(psId, {
      dimensions: [
        dim(1, { role: 'bogus' }),
        dim(2, { source_route: 'missing_route' }),
        dim(3, { source_ref: '   ' }),
        dim(4, { fid: 'fid-not-active' }),
      ],
    });
    expect(invalid.response.statusCode).toBe(200);
    expect(invalid.body.compliant).toBe(false);
    expect(invalid.body.violations).toEqual(
      expect.arrayContaining([
        'unknown_role',
        'unknown_route',
        'missing_evidence',
        'illegal_fid',
      ]),
    );

    const sensitive = await seedSpace(true);
    const sens = await submit(sensitive, {
      dimensions: [dim(1), dim(2), dim(3)],
    });
    expect(sens.body.compliant).toBe(false);
    expect(sens.body.violations).toContain('missing_risk_control');

    const normal = await seedSpace();
    const short = await submit(normal, { dimensions: [dim(1), dim(2)] });
    expect(short.body.violations).toContain('below_min');

    const many = await seedSpace();
    const ten = Array.from({ length: 10 }, (_, index) =>
      dim(index, { confidence: 0.8 + index * 0.01 }),
    );
    const result = await submit(many, { dimensions: ten });
    const dimensions = result.body.dimensions as Array<{
      field_name: string;
      status: string;
      sort_order: number;
    }>;
    expect(dimensions.filter((item) => item.status === 'selected')).toHaveLength(8);
    const backup = dimensions.filter((item) => item.status === 'backup');
    expect(backup.map((item) => item.field_name).sort()).toEqual(
      [`维度0-${suffix}`, `维度1-${suffix}`].sort(),
    );
    expect(result.body.compliant).toBe(true);

    await pool.query(`UPDATE field_pools SET gate = 'rejected' WHERE pool_id = $1`, [
      result.body.pool_id,
    ]);
    const resubmitted = await submit(many, {
      dimensions: [dim(1), dim(2)],
      target_atom_min: 5,
      target_atom_max: 10,
    });
    expect(resubmitted.response.statusCode).toBe(200);
    expect(resubmitted.body.pool_id).toBe(result.body.pool_id);
    expect(resubmitted.body).toMatchObject({ target_atom_min: 5, target_atom_max: 10 });
    expect(resubmitted.body.dimensions).toHaveLength(2);

    const missing = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${randomUUID()}/field-pools`,
      payload: {
        dimensions: [dim(1), dim(2), dim(3)],
        actor: { id: 'ops-1', roles: ['operations'] },
      },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'product space not found' });
  });
});
