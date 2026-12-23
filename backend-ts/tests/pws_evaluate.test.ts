import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('PWS readiness evaluate', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-pwst-${suffix}`;
  const intakeId = `zz-pwsi-${suffix}`;
  const psId = `zz-pwsp-${suffix}`;
  const poolId = randomUUID();
  const batchId = randomUUID();
  const candidateId = randomUUID();
  const pwcId = randomUUID();
  const atomIds = [randomUUID(), randomUUID(), randomUUID()];
  let app: ReturnType<typeof buildApp>;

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
    await pool.query(
      `INSERT INTO field_pools (pool_id, tenant_id, product_space_id, gate, compliant, violations,
                                target_atom_min, target_atom_max)
       VALUES ($1, $2, $3, 'approved', TRUE, '[]'::jsonb, 1, 10)`, [poolId, tenantId, psId],
    );
    await pool.query(
      `INSERT INTO atom_batches (batch_id, tenant_id, product_space_id, pool_id, batch_size, source,
                                 sensitive_snapshot, submitted_by)
       VALUES ($1, $2, $3, $4, 3, 'manual', false, 'ops')`, [batchId, tenantId, psId, poolId],
    );
    await pool.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content, normalized,
          risk_level, risk_source, matched_words, low_affinity, aliases, status, evidence)
       VALUES ($1, $2, $3, $4, $5, 'atom', 'atom', 'low', 'ai', '[]'::jsonb, false, '[]'::jsonb,
               'approved', 'lab')`,
      [candidateId, tenantId, batchId, psId, poolId],
    );
    for (const atomId of atomIds) {
      await pool.query(
        `INSERT INTO product_atom_instances
           (atom_id, tenant_id, product_space_id, pool_id, candidate_id, content, normalized,
            aliases, risk_level, risk_source, status, reference_count)
         VALUES ($1, $2, $3, $4, $5, $6::text, $6::varchar, '[]'::jsonb, 'low', 'ai', 'approved', 1)`,
        [atomId, tenantId, psId, poolId, candidateId, atomId],
      );
    }
    await pool.query(
      `INSERT INTO condition_packages
         (pwc_id, tenant_id, product_space_id, goals, strategy_refs, structure_refs,
          expression_refs, compliance_result, score, score_detail, score_incomplete,
          source, is_backup, gate_status, status, usage_count, high_reuse, is_hot)
       VALUES ($1, $2, $3, '["sales"]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
               '{}'::jsonb, 0.8, '{}'::jsonb, false, 'funnel', false, 'approved', 'ready', 0, false, false)`,
      [pwcId, tenantId, psId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM condition_packages WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_atom_instances WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM atom_candidates WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM atom_batches WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM field_pools WHERE pool_id = $1', [poolId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  it('creates and reuses the readiness todo only when all checks are green', async () => {
    const post = () => app.inject({
      method: 'POST', url: `/api/product-spaces/${psId}/pws/evaluate`,
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    const first = await post();
    expect(first.statusCode).toBe(200);
    const firstBody = first.json() as { all_green: boolean; todo_id: string };
    expect(firstBody.all_green).toBe(true);
    expect(firstBody.todo_id).toBeTruthy();
    const second = await post();
    expect((second.json() as { todo_id: string }).todo_id).toBe(firstBody.todo_id);
    const todos = await pool.query<{ todo_type: string; status: string }>(
      `SELECT todo_type, status FROM ops_todos WHERE entity_id = $1`, [psId],
    );
    expect(todos.rows).toEqual([{ todo_type: 'pws_ready', status: 'open' }]);

    await pool.query(`UPDATE product_atom_instances SET status = 'frozen' WHERE atom_id = $1`, [atomIds[0]]);
    const notGreen = await post();
    expect(notGreen.json()).toMatchObject({ all_green: false, todo_id: null });
    const missing = await app.inject({
      method: 'POST', url: '/api/product-spaces/zz-missing/pws/evaluate',
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(missing.statusCode).toBe(404);
  });
});
