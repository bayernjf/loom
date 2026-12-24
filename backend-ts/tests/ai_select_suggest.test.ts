import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('ai select suggest route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-ais-${suffix}`;
  const psId = randomUUID();
  const intakeId = randomUUID();
  const modelId = randomUUID();
  const goals = [`za${suffix}`.slice(0, 10), `zb${suffix}`.slice(0, 10)];
  const scenes = ['PT-CONTENT-GOAL-PLAN', 'PT-STRUCT-MATCH', 'PT-TONE-STYLE', 'PT-CONTENT-GOAL-TAG'];
  const oldRoutes = new Map<string, string>();
  let app: ReturnType<typeof buildApp>;
  const ops = { id: 'ops-ai-select', roles: ['operations'] };
  const customer = { id: 'cust-1', roles: [] };

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'submitted', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot, industry_tag, sensitive_industry)
       VALUES ($1, $2, $3, 'active', '{"product":"demo"}'::jsonb, 'tech', false)`,
      [psId, tenantId, intakeId],
    );
    for (const code of goals) {
      await pool.query(
        `INSERT INTO content_goals (code, color, ratio_min, ratio_max, status)
         VALUES ($1, '#123456', 0, 1, 'active')`,
        [code],
      );
    }
    await pool.query(
      `INSERT INTO ai_models (model_id, model_code, provider, capability, status)
       VALUES ($1, $2, 'synthetic', 'chat', 'active')`,
      [modelId, `synthetic-${suffix}`],
    );
    for (const scene of scenes) {
      const existing = await pool.query<{ model_id: string }>(
        'SELECT model_id FROM ai_scene_routes WHERE scene = $1',
        [scene],
      );
      if (existing.rows[0]) {
        oldRoutes.set(scene, existing.rows[0].model_id);
        await pool.query('UPDATE ai_scene_routes SET model_id = $2 WHERE scene = $1', [scene, modelId]);
      } else {
        await pool.query(
          'INSERT INTO ai_scene_routes (scene, model_id) VALUES ($1, $2)',
          [scene, modelId],
        );
      }
    }
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM skill_candidates WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM skill_runs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM content_goals WHERE code = ANY($1)', [goals]);
    for (const scene of scenes) {
      const previous = oldRoutes.get(scene);
      if (previous) await pool.query('UPDATE ai_scene_routes SET model_id = $2 WHERE scene = $1', [scene, previous]);
      else await pool.query('DELETE FROM ai_scene_routes WHERE scene = $1', [scene]);
    }
    await pool.query('DELETE FROM ai_models WHERE model_id = $1', [modelId]);
    await pool.end();
  });

  it('creates pending package_draft candidate for operations actor', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/ai-select/suggest',
      payload: { scene: 'PT-CONTENT-GOAL-PLAN', product_space_id: psId, actor: ops },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.run).toMatchObject({
      skill_id: 'PT-CONTENT-GOAL-PLAN', wf_id: 'WF-07', tenant_id: tenantId,
      product_space_id: psId, status: 'succeeded', source: 'delivery', created_by: 'ops-ai-select',
    });
    expect(body.candidate_ids).toHaveLength(1);
    expect(body.candidates).toHaveLength(1);
    const candidate = body.candidates[0];
    expect(candidate).toMatchObject({
      candidate_id: body.candidate_ids[0], run_id: body.run.run_id,
      skill_id: 'PT-CONTENT-GOAL-PLAN', wf_id: 'WF-07', tenant_id: tenantId,
      product_space_id: psId, target_type: 'package_draft', state: 'pending_review',
    });
    const payload = candidate.payload as { goals: Array<{ goal: string; confidence: number }> };
    expect(payload.goals.length).toBeGreaterThan(0);
    expect(payload.goals.length).toBeLessThanOrEqual(3);
    const activeGoals = await pool.query<{ code: string }>("SELECT code FROM content_goals WHERE status = 'active'");
    const activeSet = new Set(activeGoals.rows.map((row) => row.code));
    expect(payload.goals.every((item) => activeSet.has(item.goal))).toBe(true);

    const todo = await pool.query('SELECT todo_type FROM ops_todos WHERE entity_id = $1', [candidate.candidate_id]);
    expect(todo.rows).toEqual([{ todo_type: 'review_package_draft' }]);
  });

  it('enforces operations role, ps existence and required template variables', async () => {
    const forbidden = await app.inject({
      method: 'POST', url: '/api/ai-select/suggest',
      payload: { scene: 'PT-CONTENT-GOAL-PLAN', product_space_id: psId, actor: customer },
    });
    expect(forbidden.statusCode).toBe(403);

    const missingPs = await app.inject({
      method: 'POST', url: '/api/ai-select/suggest',
      payload: { scene: 'PT-CONTENT-GOAL-PLAN', product_space_id: 'no-such-ps', actor: ops },
    });
    expect(missingPs.statusCode).toBe(404);
    expect(missingPs.json()).toEqual({ detail: 'product space not found' });

    const missingGoal = await app.inject({
      method: 'POST', url: '/api/ai-select/suggest',
      payload: { scene: 'PT-TONE-STYLE', product_space_id: psId, actor: ops },
    });
    expect(missingGoal.statusCode).toBe(422);
    expect(String(missingGoal.json().detail)).toContain('missing: goal');

    const missingBody = await app.inject({
      method: 'POST', url: '/api/ai-select/suggest',
      payload: { scene: 'PT-CONTENT-GOAL-TAG', product_space_id: psId, goal: goals[0], actor: ops },
    });
    expect(missingBody.statusCode).toBe(422);
    expect(String(missingBody.json().detail)).toContain('missing: body');

    const missingSlot = await app.inject({
      method: 'POST', url: '/api/ai-select/suggest',
      payload: { scene: 'PT-STRUCT-MATCH', product_space_id: psId, slot_id: randomUUID(), actor: ops },
    });
    expect(missingSlot.statusCode).toBe(404);
    expect(missingSlot.json()).toEqual({ detail: 'publish slot not found' });
  });
});
