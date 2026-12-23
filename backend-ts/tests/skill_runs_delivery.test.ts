import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('skill7 delivery route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-sr-${suffix}`;
  const intakeId = randomUUID();
  const productSpaceId = randomUUID();
  const runIds: string[] = [];
  const candidateIds: string[] = [];
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'in_review', '{"product_name":"Skill Run"}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, profile_snapshot, lifecycle)
       VALUES ($1, $2, $3, '{}'::jsonb, 'modeling')`,
      [productSpaceId, tenantId, intakeId],
    );
  });

  afterAll(async () => {
    await app?.close();
    if (runIds.length) {
      await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [runIds]);
      await pool.query('DELETE FROM skill_candidates WHERE run_id = ANY($1)', [runIds]);
      await pool.query('DELETE FROM skill_runs WHERE run_id = ANY($1)', [runIds]);
    }
    if (candidateIds.length) {
      await pool.query("DELETE FROM ops_todos WHERE entity_type = 'skill_candidate' AND entity_id = ANY($1)", [candidateIds]);
    }
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  it('validates role, registry and payloads then persists run, candidates, todos and audit', async () => {
    const forbidden = await app.inject({
      method: 'POST', url: '/api/skill-runs',
      payload: {
        skill_id: 'PWC-BUILDER', product_space_id: productSpaceId,
        candidates: [{ target_type: 'pwc_combo', payload: { combos: [{ atom_ids: ['a', 'b'] }] } }],
        actor: { id: 'reviewer', roles: ['product_reviewer'] },
      },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ detail: 'requires one of roles: operations' });

    const unknown = await app.inject({
      method: 'POST', url: '/api/skill-runs',
      payload: {
        skill_id: 'NO-SUCH-SKILL', product_space_id: productSpaceId,
        candidates: [{ target_type: 'pwc_combo', payload: { combos: [{ atom_ids: ['a', 'b'] }] } }],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().detail).toContain('unregistered skill/workflow');

    const badPayload = await app.inject({
      method: 'POST', url: '/api/skill-runs',
      payload: {
        skill_id: 'PWC-BUILDER', product_space_id: productSpaceId,
        candidates: [{ target_type: 'pwc_combo', payload: { combos: [] } }],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(badPayload.statusCode).toBe(422);
    expect(badPayload.json()).toEqual({ detail: 'payload.combos must be a non-empty list' });

    const wrongAnchor = await app.inject({
      method: 'POST', url: '/api/skill-runs',
      payload: {
        skill_id: 'PWC-BUILDER', intake_id: intakeId,
        candidates: [{ target_type: 'pwc_combo', payload: { combos: [{ atom_ids: ['a', 'b'] }] } }],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(wrongAnchor.statusCode).toBe(422);
    expect(wrongAnchor.json()).toEqual({ detail: 'pwc_combo delivery must use product_space_id anchor' });

    const delivered = await app.inject({
      method: 'POST', url: '/api/skill-runs',
      payload: {
        skill_id: 'PWC-BUILDER', product_space_id: productSpaceId,
        input: { brief: 'x' }, output: { combos: 1 }, input_tokens: 12, output_tokens: 34, confidence: 0.8,
        candidates: [{ target_type: 'pwc_combo', payload: { combos: [{ atom_ids: ['a', 'b'], goals: ['sales'], logic_score: 0.7, fit_score: 0.6 }] } }],
        actor: { id: 'ops', roles: ['operations'], ignored: true },
      },
    });
    expect(delivered.statusCode).toBe(200);
    const data = delivered.json();
    runIds.push(data.run.run_id);
    candidateIds.push(...data.candidate_ids);
    expect(data.run).toMatchObject({
      skill_id: 'PWC-BUILDER', wf_id: 'WF-04', tenant_id: tenantId,
      product_space_id: productSpaceId, intake_id: null, status: 'succeeded', source: 'delivery',
      input: { brief: 'x' }, output: { combos: 1 }, input_tokens: 12, output_tokens: 34,
      confidence: 0.8, error: null, created_by: 'ops',
    });
    expect(data.candidate_ids).toHaveLength(1);

    const candidate = await pool.query('SELECT * FROM skill_candidates WHERE candidate_id = $1', [data.candidate_ids[0]]);
    expect(candidate.rows[0]).toMatchObject({
      run_id: data.run.run_id, candidate_index: 0, skill_id: 'PWC-BUILDER', wf_id: 'WF-04',
      tenant_id: tenantId, product_space_id: productSpaceId, intake_id: null,
      target_type: 'pwc_combo', state: 'pending_review',
    });
    const todo = await pool.query('SELECT * FROM ops_todos WHERE entity_id = $1', [data.candidate_ids[0]]);
    expect(todo.rows[0]).toMatchObject({
      tenant_id: tenantId, todo_type: 'review_pwc_combo', entity_type: 'skill_candidate',
      status: 'open', assignee_role: 'product_reviewer',
      detail: { wf_id: 'WF-04', target_type: 'pwc_combo', run_id: data.run.run_id, candidate_index: 0 },
    });
    expect(new Date(todo.rows[0].due_at).getTime()).toBeGreaterThan(Date.now() + 60 * 60 * 1000);

    const intakeDelivered = await app.inject({
      method: 'POST', url: '/api/skill-runs',
      payload: {
        skill_id: 'CAT-RECOG', intake_id: intakeId,
        candidates: [{ target_type: 'c1_recognition', payload: { signals: { s1: 0.4 }, candidates: [{ category_id: 'c1', conf: 0.6 }] } }],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(intakeDelivered.statusCode).toBe(200);
    const intakeData = intakeDelivered.json();
    runIds.push(intakeData.run.run_id);
    candidateIds.push(...intakeData.candidate_ids);
    expect(intakeData.run).toMatchObject({
      skill_id: 'CAT-RECOG', wf_id: 'WF-01', tenant_id: tenantId,
      product_space_id: null, intake_id: intakeId,
    });
    const intakeTodo = await pool.query('SELECT todo_type, assignee_role FROM ops_todos WHERE entity_id = $1', [intakeData.candidate_ids[0]]);
    expect(intakeTodo.rows[0]).toEqual({ todo_type: 'review_c1_recognition', assignee_role: 'operations' });

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      'SELECT action, detail FROM audit_logs WHERE entity_id = ANY($1) ORDER BY created_at',
      [runIds],
    );
    expect(audits.rows.map((r) => r.action)).toEqual(['skill7.run_delivered', 'skill7.run_delivered']);
    expect(audits.rows[0]!.detail).toMatchObject({
      skill_id: 'PWC-BUILDER', wf_id: 'WF-04', candidates: 1, source: 'delivery', anchor: 'product_space',
    });
    expect(audits.rows[1]!.detail).toMatchObject({ skill_id: 'CAT-RECOG', anchor: 'intake' });
  });
});
