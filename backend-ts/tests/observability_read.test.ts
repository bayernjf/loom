import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('change ledger, dashboards, SLA todos and skill run reads', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const skillId = `zz-skill-${suffix}`;
  const modelId = `zz-model-${suffix}`;
  const productSpaceId = `zz-ps-${suffix}`;
  const intakeId = `zz-intake-${suffix}`;
  const runIds: string[] = [];
  const candidateIds: string[] = [];
  const todoIds: string[] = [];
  const auditIds: string[] = [];
  const targetTypePending = `zz_type_${suffix}`;
  const todoType = `zz_todo_${suffix}`;
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();

    const auditId = randomUUID();
    auditIds.push(auditId);
    await pool.query(
      `INSERT INTO audit_logs
         (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
       VALUES ($1, '_platform', 'pa', '["platform_admin"]'::jsonb,
               'skill_prompt.publish', 'skill_prompt', $2, '{"version":"v0.1"}'::jsonb, now())`,
      [auditId, `zz-prompt-${suffix}`],
    );

    for (const [status, tokens, cost, createdAt] of [
      ['succeeded', 100, 0.5, '2026-12-22T10:00:00Z'],
      ['succeeded', 50, 0.25, '2026-12-22T12:00:00Z'],
      ['failed', 10, 0, '2026-12-22T13:00:00Z'],
    ] as const) {
      const runId = randomUUID();
      runIds.push(runId);
      await pool.query(
        `INSERT INTO skill_runs
           (run_id, skill_id, wf_id, tenant_id, product_space_id, status, source,
            input, output, input_tokens, output_tokens, confidence, error, created_by,
            created_at, intake_id, model_id, input_cost, output_cost, currency_code)
         VALUES ($1, $2, 'WF-01', 't-zz', $3, $4, 'delivery',
                 '{"a":1}'::jsonb, '{"b":2}'::jsonb, $5, 5, 0.9, $6, 'ops',
                 $7, $8, $9, $10, $11, 'USD')`,
        [
          runId, skillId, productSpaceId, status, tokens,
          status === 'failed' ? 'boom' : null, createdAt, intakeId,
          status === 'failed' ? null : modelId,
          status === 'failed' ? null : cost,
          status === 'failed' ? null : 0.1,
        ],
      );
    }

    const pendingId = randomUUID();
    const reviewedId = randomUUID();
    candidateIds.push(pendingId, reviewedId);
    await pool.query(
      `INSERT INTO skill_candidates
         (candidate_id, run_id, candidate_index, skill_id, wf_id, tenant_id,
          product_space_id, intake_id, target_type, payload, state, reviewed_at, created_at)
       VALUES ($1, $2, 0, $3, 'WF-01', 't-zz', $4, $5, $6, '{}'::jsonb, 'pending_review', NULL, '2026-12-22T09:00:00Z'),
              ($7, $2, 1, $3, 'WF-01', 't-zz', $4, $5, 'zz_reviewed', '{}'::jsonb, 'applied', '2026-12-22T15:00:00Z', '2026-12-22T09:00:00Z')`,
      [pendingId, runIds[0], skillId, productSpaceId, intakeId, targetTypePending, reviewedId],
    );

    for (const [status, todoTypeValue, dueAt, resolvedAt] of [
      ['open', todoType, '2099-01-01T00:00:00Z', null],
      ['open', 'law_review', new Date(Date.now() + 12 * 3600 * 1000).toISOString(), null],
      ['escalated', todoType, '2026-12-22T00:00:00Z', null],
      ['resolved', todoType, '2026-12-22T00:00:00Z', '2026-12-22T16:00:00Z'],
    ] as const) {
      const todoId = randomUUID();
      todoIds.push(todoId);
      await pool.query(
        `INSERT INTO ops_todos
           (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
            assignee_role, due_at, escalated_at, resolved_at)
         VALUES ($1, 't-zz', $2, 'zz_entity', $3, $4, 'operations', $5, $6, $7)`,
        [
          todoId, todoTypeValue, randomUUID(), status, dueAt,
          status === 'escalated' ? dueAt : null, resolvedAt,
        ],
      );
    }
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE id = ANY($1)', [auditIds]);
    await pool.query('DELETE FROM skill_candidates WHERE candidate_id = ANY($1)', [candidateIds]);
    await pool.query('DELETE FROM skill_runs WHERE run_id = ANY($1)', [runIds]);
    await pool.query('DELETE FROM ops_todos WHERE todo_id = ANY($1)', [todoIds]);
    await pool.end();
  });

  it('serves change ledger with role gate and rollback classification', async () => {
    const noActor = await app.inject({ method: 'GET', url: '/api/admin/change-ledger' });
    expect(noActor.statusCode).toBe(422);

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/change-ledger?actor_id=u&roles=dictionary_admin',
    });
    expect(forbidden.statusCode).toBe(403);

    const ledger = await app.inject({
      method: 'GET',
      url: '/api/admin/change-ledger?actor_id=ops&roles=operations&mechanism=skill_prompt&limit=200',
    });
    expect(ledger.statusCode).toBe(200);
    const body = ledger.json() as { total: number; items: Array<Record<string, unknown>> };
    expect(body.items).toContainEqual(
      expect.objectContaining({
        id: auditIds[0],
        action: 'skill_prompt.publish',
        mechanism: 'skill_prompt',
        rollbackability: 'no_surface',
        ops_surface: 'Prompt 版本回滚操作面随 design §3.1 乙 待裁',
        detail: { version: 'v0.1' },
      }),
    );

    const unknown = await app.inject({
      method: 'GET',
      url: '/api/admin/change-ledger?actor_id=ops&roles=operations&mechanism=nope',
    });
    expect(unknown.json()).toEqual({ total: 0, items: [] });

    const badLimit = await app.inject({
      method: 'GET',
      url: '/api/admin/change-ledger?actor_id=ops&roles=operations&limit=0',
    });
    expect(badLimit.statusCode).toBe(422);
  });

  it('aggregates token cost and review workload dashboards for platform_admin', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/dashboards/token-cost?actor_id=ops&roles=operations',
    });
    expect(forbidden.statusCode).toBe(403);

    const tokenCost = await app.inject({
      method: 'GET',
      url: '/api/admin/dashboards/token-cost?actor_id=pa&roles=platform_admin&date_from=2026-12-22&date_to=2026-12-22',
    });
    expect(tokenCost.statusCode).toBe(200);
    const cost = tokenCost.json() as {
      window: { from: string; to: string };
      daily: Array<Record<string, unknown>>;
      by_skill: Array<Record<string, unknown>>;
      failed_by_skill: Array<Record<string, unknown>>;
      totals: Record<string, unknown>;
    };
    expect(cost.window).toEqual({ from: '2026-12-22', to: '2026-12-22' });
    expect(cost.daily).toContainEqual({
      date: '2026-12-22',
      model_id: modelId,
      currency_code: 'USD',
      runs: 2,
      input_tokens: 150,
      output_tokens: 10,
      input_cost: 0.75,
      output_cost: 0.2,
      total_cost: 0.95,
    });
    expect(cost.by_skill).toContainEqual({
      skill_id: skillId,
      currency_code: 'USD',
      runs: 2,
      input_tokens: 150,
      output_tokens: 10,
      total_cost: 0.95,
    });
    expect(cost.failed_by_skill).toContainEqual({ skill_id: skillId, failed_runs: 1 });
    expect(cost.totals.runs).toBeGreaterThanOrEqual(2);
    expect(cost.totals.failed_runs).toBeGreaterThanOrEqual(1);

    const badWindow = await app.inject({
      method: 'GET',
      url: '/api/admin/dashboards/token-cost?actor_id=pa&roles=platform_admin&date_from=2026-12-23&date_to=2026-12-22',
    });
    expect(badWindow.statusCode).toBe(422);

    const workload = await app.inject({
      method: 'GET',
      url: '/api/admin/dashboards/review-workload?actor_id=pa&roles=platform_admin&date_from=2026-12-22&date_to=2026-12-22',
    });
    expect(workload.statusCode).toBe(200);
    const work = workload.json() as {
      backlog: { candidates: Array<Record<string, unknown>>; todos: Array<Record<string, unknown>>; totals: Record<string, number> };
      window_output: { candidates_decided: Array<Record<string, unknown>>; todos_resolved: Array<Record<string, unknown>> };
    };
    expect(work.backlog.candidates).toContainEqual(
      expect.objectContaining({ target_type: targetTypePending, pending: 1 }),
    );
    expect(work.backlog.todos).toContainEqual({
      todo_type: todoType,
      open: 1,
      overdue: 0,
      escalated: 1,
    });
    expect(work.window_output.candidates_decided).toContainEqual({ state: 'applied', count: 1 });
    expect(work.window_output.todos_resolved).toContainEqual({ todo_type: todoType, count: 1 });
    expect(work.backlog.totals.pending_candidates).toBeGreaterThanOrEqual(1);
  });

  it('lists SLA todos with derived states and filter validation', async () => {
    const invalid = await app.inject({
      method: 'GET',
      url: '/api/admin/sla/todos?actor_id=pa&roles=platform_admin&status=bogus',
    });
    expect(invalid.statusCode).toBe(422);

    const all = await app.inject({
      method: 'GET',
      url: '/api/admin/sla/todos?actor_id=pa&roles=platform_admin&status=all',
    });
    expect(all.statusCode).toBe(200);
    const rows = all.json() as Array<Record<string, unknown>>;
    const byId = new Map(rows.map((row) => [row.todo_id, row]));
    expect(byId.get(todoIds[0])).toMatchObject({ status: 'open', sla_state: 'green' });
    expect(byId.get(todoIds[1])).toMatchObject({ todo_type: 'law_review', sla_state: 'yellow' });
    expect(byId.get(todoIds[2])).toMatchObject({ status: 'escalated', sla_state: 'red' });
    expect(byId.get(todoIds[3])).toMatchObject({ status: 'resolved', sla_state: 'resolved' });

    const openOnly = await app.inject({
      method: 'GET',
      url: '/api/admin/sla/todos?actor_id=pa&roles=platform_admin&status=open',
    });
    expect((openOnly.json() as Array<{ status: string }>).every((row) => row.status === 'open')).toBe(
      true,
    );
  });

  it('lists and retrieves skill runs and candidates', async () => {
    const runs = await app.inject({
      method: 'GET',
      url: `/api/skill-runs?product_space_id=${productSpaceId}&intake_id=${intakeId}`,
    });
    expect(runs.statusCode).toBe(200);
    const runRows = (runs.json() as { runs: Array<Record<string, unknown>> }).runs;
    expect(runRows.length).toBe(3);
    expect(runRows.map((row) => row.run_id)).toContain(runIds[0]);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/skill-runs/${runIds[0]}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      run_id: runIds[0],
      skill_id: skillId,
      input: { a: 1 },
      output: { b: 2 },
      input_tokens: 100,
      output_tokens: 5,
      confidence: 0.9,
      source: 'delivery',
    });

    const missing = await app.inject({
      method: 'GET',
      url: `/api/skill-runs/${randomUUID()}`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'skill run not found' });

    const candidates = await app.inject({
      method: 'GET',
      url: `/api/skill-candidates?state=pending_review&intake_id=${intakeId}`,
    });
    expect(candidates.statusCode).toBe(200);
    const candRows = (candidates.json() as { candidates: Array<Record<string, unknown>> })
      .candidates;
    expect(candRows.length).toBe(1);
    expect(candRows[0]).toMatchObject({
      candidate_id: candidateIds[0],
      run_id: runIds[0],
      target_type: targetTypePending,
      state: 'pending_review',
      human_modified: false,
    });
  });
});
