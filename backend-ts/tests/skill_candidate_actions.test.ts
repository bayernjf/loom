import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('skill candidate decision and workbench batch approve routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-sa-${suffix}`;
  const goal = `sg${suffix}`.slice(0, 12);
  const runReject = randomUUID();
  const runModify = randomUUID();
  const runBatch = randomUUID();
  const runLow = randomUUID();
  const candReject = randomUUID();
  const candModify = randomUUID();
  const candBatch1 = randomUUID();
  const candBatch2 = randomUUID();
  const candLow = randomUUID();
  const runIds = [runReject, runModify, runBatch, runLow];
  const candIds = [candReject, candModify, candBatch1, candBatch2, candLow];
  let app: ReturnType<typeof buildApp>;

  async function insertRunAndCandidate(
    runId: string,
    candidateId: string,
    confidence: number,
    payload: Record<string, unknown>,
    withTodo = false,
  ) {
    await pool.query(
      `INSERT INTO skill_runs
         (run_id, skill_id, wf_id, tenant_id, status, source, confidence, created_by)
       VALUES ($1, 'PT-CONTENT-GOAL-PLAN', 'WF-07', $2, 'succeeded', 'delivery', $3, 'ops')`,
      [runId, tenantId, confidence],
    );
    await pool.query(
      `INSERT INTO skill_candidates
         (candidate_id, run_id, candidate_index, skill_id, wf_id, tenant_id,
          target_type, payload, state)
       VALUES ($1, $2, 0, 'PT-CONTENT-GOAL-PLAN', 'WF-07', $3, 'package_draft', $4::jsonb, 'pending_review')`,
      [candidateId, runId, tenantId, JSON.stringify(payload)],
    );
    if (withTodo) {
      await pool.query(
        `INSERT INTO ops_todos
           (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role, detail, due_at)
         VALUES ($1, $2, 'review_package_draft', 'skill_candidate', $3, 'open', 'operations', '{}'::jsonb, now() + interval '1 day')`,
        [randomUUID(), tenantId, candidateId],
      );
    }
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query("INSERT INTO content_goals (code, status) VALUES ($1, 'active')", [goal]);
    await insertRunAndCandidate(runReject, candReject, 0.9, { goal }, true);
    await insertRunAndCandidate(runModify, candModify, 0.9, { goal }, true);
    await pool.query(
      `INSERT INTO skill_runs (run_id, skill_id, wf_id, tenant_id, status, source, confidence, created_by)
       VALUES ($1, 'PT-CONTENT-GOAL-PLAN', 'WF-07', $2, 'succeeded', 'delivery', 0.9, 'ops')`,
      [runBatch, tenantId],
    );
    for (const [index, candidateId] of [candBatch1, candBatch2].entries()) {
      await pool.query(
        `INSERT INTO skill_candidates
           (candidate_id, run_id, candidate_index, skill_id, wf_id, tenant_id,
            target_type, payload, state)
         VALUES ($1, $2, $3, 'PT-CONTENT-GOAL-PLAN', 'WF-07', $4, 'package_draft', $5::jsonb, 'pending_review')`,
        [candidateId, runBatch, index, tenantId, JSON.stringify({ goal })],
      );
    }
    await insertRunAndCandidate(runLow, candLow, 0.1, { goal }, false);
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [candIds]);
    await pool.query('DELETE FROM ops_todos WHERE entity_id = ANY($1)', [candIds]);
    await pool.query('DELETE FROM skill_candidates WHERE run_id = ANY($1)', [runIds]);
    await pool.query('DELETE FROM skill_runs WHERE run_id = ANY($1)', [runIds]);
    await pool.query('DELETE FROM content_goals WHERE code = $1', [goal]);
    await pool.end();
  });

  it('rejects, modifies, batch-approves and gates low-confidence candidates', async () => {
    const missing = await app.inject({
      method: 'POST', url: `/api/skill-candidates/${randomUUID()}/decision`,
      payload: { decision: 'rejected', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'skill candidate not found' });

    const forbidden = await app.inject({
      method: 'POST', url: `/api/skill-candidates/${candReject}/decision`,
      payload: { decision: 'rejected', actor: { id: 'rev', roles: ['product_reviewer'] } },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ detail: 'requires one of roles: operations' });

    const rejected = await app.inject({
      method: 'POST', url: `/api/skill-candidates/${candReject}/decision`,
      payload: { decision: 'rejected', reason: 'not usable', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json()).toMatchObject({
      candidate_id: candReject, state: 'archived', review_note: 'not usable', reviewed_by: 'ops',
    });
    const rejectTodo = await pool.query('SELECT status, resolution FROM ops_todos WHERE entity_id = $1', [candReject]);
    expect(rejectTodo.rows[0]).toEqual({ status: 'resolved', resolution: 'archived' });

    const missingModified = await app.inject({
      method: 'POST', url: `/api/skill-candidates/${candModify}/decision`,
      payload: { decision: 'modified', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(missingModified.statusCode).toBe(422);
    expect(missingModified.json()).toEqual({ detail: 'decision=modified requires a replacement payload' });

    const modified = await app.inject({
      method: 'POST', url: `/api/skill-candidates/${candModify}/decision`,
      payload: {
        decision: 'modified', payload: { goal }, reason: 'picked goal', actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(modified.statusCode).toBe(200);
    expect(modified.json()).toMatchObject({
      candidate_id: candModify, state: 'applied', human_modified: true,
      applied_refs: [`goal:${goal}`], review_note: 'picked goal', reviewed_by: 'ops',
    });
    const applyTodo = await pool.query('SELECT status, resolution FROM ops_todos WHERE entity_id = $1', [candModify]);
    expect(applyTodo.rows[0]).toEqual({ status: 'resolved', resolution: 'applied' });

    const low = await app.inject({
      method: 'POST', url: '/api/review-workbench/batch-approve',
      payload: { candidate_ids: [candLow], actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(low.statusCode).toBe(422);
    expect(low.json().detail).toContain(`candidate ${candLow} not batch-eligible:`);
    const lowState = await pool.query('SELECT state FROM skill_candidates WHERE candidate_id = $1', [candLow]);
    expect(lowState.rows[0].state).toBe('pending_review');

    const mixedRole = await app.inject({
      method: 'POST', url: '/api/review-workbench/batch-approve',
      payload: { candidate_ids: [candBatch1], actor: { id: 'rev', roles: ['product_reviewer'] } },
    });
    expect(mixedRole.statusCode).toBe(403);
    expect(mixedRole.json().detail).toContain('candidate ');

    const batched = await app.inject({
      method: 'POST', url: '/api/review-workbench/batch-approve',
      payload: {
        candidate_ids: [candBatch1, candBatch2], reason: 'bulk ok', actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(batched.statusCode).toBe(200);
    expect(batched.json()).toMatchObject({ count: 2 });
    expect(batched.json().approved.map((c: { candidate_id: string; state: string }) => [c.candidate_id, c.state]))
      .toEqual([[candBatch1, 'applied'], [candBatch2, 'applied']]);

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      'SELECT action, detail FROM audit_logs WHERE entity_id = ANY($1) ORDER BY created_at, id',
      [candIds],
    );
    expect(audits.rows.map((row) => row.action)).toEqual([
      'skill7.candidate_rejected', 'skill7.candidate_applied',
      'skill7.candidate_applied', 'skill7.candidate_applied', 'workbench.batch_approved',
    ]);
    expect(audits.rows[4]!.detail).toMatchObject({ candidate_ids: [candBatch1, candBatch2] });
  });
});
