import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('C1 recognition and C7 four-layer resolution', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-c1-${suffix}`;
  const intakeIds: string[] = [];
  const categoryIds: string[] = [];
  const candidateIds: string[] = [];
  const fieldIds: string[] = [];
  const actor = { id: 'ops-1', roles: ['operations'] };
  const admin = { id: 'dict-1', roles: ['dictionary_admin'] };
  let app: FastifyInstance;
  let weightModified = false;
  const originalWeights: Array<{
    signal: string;
    signal_name: string;
    enabled: boolean;
    weight: number;
    scoring_method: string | null;
  }> = [];

  async function seedIntake(status: string, profile: Record<string, string> = {}) {
    const id = randomUUID();
    intakeIds.push(id);
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [id, tenantId, status, JSON.stringify(profile)],
    );
    return id;
  }

  async function seedCategory(name: string, parentId: string | null = null) {
    const r = await app.inject({
      method: 'POST',
      url: '/api/categories',
      payload: { name: `${name}-${suffix}`, parent_id: parentId, actor: admin },
    });
    expect([200, 201]).toContain(r.statusCode);
    const id = String((r.json() as { category_id: string }).category_id);
    categoryIds.push(id);
    return id;
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    const existing = await pool.query<{
      signal: string;
      signal_name: string;
      enabled: boolean;
      weight: number;
      scoring_method: string | null;
    }>(
      `SELECT signal, signal_name, enabled, weight, scoring_method
         FROM c1_signal_weights ORDER BY signal`,
    );
    if (existing.rows.length === 0) {
      weightModified = true;
      await pool.query(
        `INSERT INTO c1_signal_weights (signal, signal_name, enabled, weight, scoring_method)
         VALUES ('s_a', 'Signal A', TRUE, 0.7, 'direct'),
                ('s_b', 'Signal B', TRUE, 0.3, 'direct')`,
      );
    } else {
      originalWeights.push(...existing.rows);
    }
    // Ensure a deterministic default + high industry tier for this suite.
    await pool.query(
      `INSERT INTO c1_industry_thresholds
         (industry, keywords, threshold, sensitive, enabled, is_default, updated_at)
       VALUES ($1, '[]'::jsonb, 0.75, FALSE, TRUE, FALSE, now())
       ON CONFLICT (industry) DO UPDATE SET threshold = 0.75, enabled = TRUE`,
      [`zz_c1_ind_${suffix}`],
    );
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [candidateIds]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'DELETE FROM ops_todos WHERE entity_type = $1 AND entity_id = ANY($2)',
      ['g2_field_candidate', candidateIds],
    );
    await pool.query('DELETE FROM c7_runs WHERE intake_id = ANY($1)', [intakeIds]);
    await pool.query('DELETE FROM c1_records WHERE intake_id = ANY($1)', [intakeIds]);
    await pool.query('DELETE FROM g2_field_candidates WHERE candidate_id = ANY($1)', [candidateIds]);
    await pool.query('DELETE FROM g1_category_templates WHERE category_id = ANY($1)', [categoryIds]);
    await pool.query('DELETE FROM g1_categories WHERE category_id = ANY($1)', [categoryIds]);
    await pool.query('DELETE FROM g2_fields WHERE fid = ANY($1)', [fieldIds]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = ANY($1)', [intakeIds]);
    await pool.query('DELETE FROM c1_industry_thresholds WHERE industry = $1', [
      `zz_c1_ind_${suffix}`,
    ]);
    if (weightModified) {
      await pool.query(`DELETE FROM c1_signal_weights WHERE signal IN ('s_a','s_b')`);
    } else if (originalWeights.length) {
      for (const row of originalWeights) {
        await pool.query(
          `UPDATE c1_signal_weights
              SET signal_name = $2, enabled = $3, weight = $4, scoring_method = $5
            WHERE signal = $1`,
          [row.signal, row.signal_name, row.enabled, row.weight, row.scoring_method],
        );
      }
    }
    await pool.end();
  });

  it('computes weighted conf and routes direct_approve / ops_assist / cold_start', async () => {
    const weights = await pool.query<{ signal: string; weight: number; enabled: boolean }>(
      'SELECT signal, weight, enabled FROM c1_signal_weights WHERE enabled = TRUE ORDER BY signal',
    );
    const signals: Record<string, number> = {};
    for (const row of weights.rows) signals[row.signal] = 0.9;
    const base = {
      signals,
      candidates: [{ category_id: randomUUID(), conf: 0.9 }],
      industry: `zz_c1_ind_${suffix}`,
      actor,
    };

    const missing = await app.inject({
      method: 'POST',
      url: `/api/intakes/${randomUUID()}/c1-recognition`,
      payload: base,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'intake not found' });

    const wrongState = await seedIntake('submitted');
    const notAllowed = await app.inject({
      method: 'POST',
      url: `/api/intakes/${wrongState}/c1-recognition`,
      payload: base,
    });
    expect(notAllowed.statusCode).toBe(409);
    expect(String((notAllowed.json() as { detail: string }).detail)).toContain('ai_recognizing');

    const directId = await seedIntake('ai_recognizing', { f_name: 'demo' });
    const direct = await app.inject({
      method: 'POST',
      url: `/api/intakes/${directId}/c1-recognition`,
      payload: base,
    });
    expect(direct.statusCode).toBe(200);
    expect(direct.json()).toMatchObject({
      branch: 'direct_approve',
      intake_status: 'submitted',
      industry: `zz_c1_ind_${suffix}`,
      todo_id: null,
    });
    expect((direct.json() as { conf: number }).conf).toBeCloseTo(0.9, 4);

    const opsId = await seedIntake('ai_recognizing');
    const ops = await app.inject({
      method: 'POST',
      url: `/api/intakes/${opsId}/c1-recognition`,
      payload: {
        ...base,
        signals: Object.fromEntries(Object.keys(signals).map((key) => [key, 0.7])),
        candidates: [
          { category_id: randomUUID(), conf: 0.8 },
          { category_id: randomUUID(), conf: 0.75 },
        ],
      },
    });
    expect(ops.statusCode).toBe(200);
    const opsBody = ops.json() as { branch: string; intake_status: string; todo_id: string };
    expect(opsBody).toMatchObject({ branch: 'ops_assist', intake_status: 'pending_confirm' });
    expect(opsBody.todo_id).toBeTruthy();
    const todo = await pool.query<{ todo_type: string; assignee_role: string }>(
      'SELECT todo_type, assignee_role FROM ops_todos WHERE todo_id = $1',
      [opsBody.todo_id],
    );
    expect(todo.rows[0]).toEqual({ todo_type: 'ops_assist_category', assignee_role: 'operations' });

    const coldId = await seedIntake('ai_recognizing');
    const coldMissing = await app.inject({
      method: 'POST',
      url: `/api/intakes/${coldId}/c1-recognition`,
      payload: {
        ...base,
        signals: Object.fromEntries(Object.keys(signals).map((key) => [key, 0.2])),
        candidates: [],
      },
    });
    expect(coldMissing.statusCode).toBe(422);
    const pendingId = randomUUID();
    const cold = await app.inject({
      method: 'POST',
      url: `/api/intakes/${coldId}/c1-recognition`,
      payload: {
        ...base,
        signals: Object.fromEntries(Object.keys(signals).map((key) => [key, 0.2])),
        candidates: [],
        category_pending_id: pendingId,
      },
    });
    expect(cold.statusCode).toBe(200);
    expect(cold.json()).toMatchObject({ branch: 'cold_start', intake_status: 'category_creating' });
    const intake = await pool.query<{ category_pending_id: string }>(
      'SELECT category_pending_id FROM product_intake_applications WHERE intake_id = $1',
      [coldId],
    );
    expect(intake.rows[0]?.category_pending_id).toBe(pendingId);

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE action = 'c1.recognize' AND entity_id = ANY($1)`,
      [[directId, opsId, coldId]],
    );
    expect(audits.rowCount).toBe(3);
  });

  it('resolves C7 layers 1-4, enforces Q68 fids and reuses candidates without duplicate todos', async () => {
    const intakeId = await seedIntake('submitted');
    for (const fid of [`zz_f_${suffix}`, `zz_g_${suffix}`]) fieldIds.push(fid);
    await pool.query(
      `INSERT INTO g2_fields (fid, cat, field_name, status)
       VALUES ($1, 'common', 'ZZ F', 'active'), ($2, 'common', 'ZZ G', 'active')`,
      fieldIds,
    );
    const parent = await seedCategory('父类');
    const sibling = await seedCategory('兄弟', parent);
    const template = await app.inject({
      method: 'PUT',
      url: `/api/categories/${sibling}/template`,
      payload: { field_list: [`zz_f_${suffix}`], status: 'approved', actor: admin },
    });
    expect(template.statusCode).toBe(200);

    const layer1 = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/c7-runs`,
      payload: {
        category_id: sibling,
        required_fids: [`zz_f_${suffix}`],
        actor,
      },
    });
    expect(layer1.statusCode).toBe(200);
    expect(layer1.json()).toMatchObject({
      layer: 1,
      field_list: [`zz_f_${suffix}`],
      candidate_ids: [],
    });

    const child = await seedCategory('同父新类', parent);
    const layer2 = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/c7-runs`,
      payload: { category_id: child, required_fids: [`zz_f_${suffix}`], actor },
    });
    expect(layer2.statusCode).toBe(200);
    expect(layer2.json()).toMatchObject({ layer: 2, field_list: [`zz_f_${suffix}`] });

    const missingCategory = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/c7-runs`,
      payload: { category_id: randomUUID(), actor },
    });
    expect(missingCategory.statusCode).toBe(404);
    expect(missingCategory.json()).toEqual({ detail: 'category not found' });

    const solo = await seedCategory('独立类');
    const layer3 = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/c7-runs`,
      payload: {
        category_id: solo,
        required_fids: [`zz_f_${suffix}`, `zz_g_${suffix}`],
        actor,
      },
    });
    expect(layer3.statusCode).toBe(200);
    expect(layer3.json()).toMatchObject({
      layer: 3,
      field_list: [`zz_f_${suffix}`, `zz_g_${suffix}`],
    });

    const fieldName = `ZZ新字段-${suffix}`;
    const layer4 = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/c7-runs`,
      payload: {
        category_id: solo,
        required_fids: [`zz_f_${suffix}`, 'm1', 'm2', 'm3'],
        l4_proposals: [{ field_name: fieldName, definition: 'layer4' }],
        actor,
      },
    });
    expect(layer4.statusCode).toBe(200);
    const l4Body = layer4.json() as {
      layer: number;
      candidate_ids: string[];
      field_list: unknown[];
    };
    expect(l4Body.layer).toBe(4);
    expect(l4Body.candidate_ids).toHaveLength(1);
    expect(l4Body.field_list[l4Body.field_list.length - 1]).toEqual({
      candidate_id: l4Body.candidate_ids[0],
    });
    candidateIds.push(...l4Body.candidate_ids);
    const todo = await pool.query<{ assignee_role: string; entity_type: string }>(
      `SELECT assignee_role, entity_type FROM ops_todos WHERE entity_id = $1`,
      [l4Body.candidate_ids[0]],
    );
    expect(todo.rows[0]).toEqual({
      assignee_role: 'dictionary_admin',
      entity_type: 'g2_field_candidate',
    });

    const reused = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/c7-runs`,
      payload: {
        category_id: solo,
        required_fids: ['m1', 'm2', 'm3'],
        l4_proposals: [{ field_name: fieldName }],
        actor,
      },
    });
    expect(reused.json()).toMatchObject({ layer: 4, candidate_ids: l4Body.candidate_ids });
    const todos = await pool.query(
      `SELECT todo_id FROM ops_todos WHERE entity_id = $1`,
      [l4Body.candidate_ids[0]],
    );
    expect(todos.rowCount).toBe(1);

    const illegalProposal = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/c7-runs`,
      payload: {
        category_id: sibling,
        l4_proposals: [{ field_name: '黑户', fid: '-' }],
        actor,
      },
    });
    expect(illegalProposal.statusCode).toBe(422);

    const illegalRequired = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/c7-runs`,
      payload: { category_id: solo, required_fids: ['-'], actor },
    });
    expect(illegalRequired.statusCode).toBe(422);

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE action = 'c7.run' AND entity_id = $1`,
      [intakeId],
    );
    expect(audits.rowCount).toBeGreaterThanOrEqual(5);
  });
});
