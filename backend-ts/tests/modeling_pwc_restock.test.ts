import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('C1/C7 modeling, PWC build and restock worker routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-mpr-${suffix}`;
  const intakeC1 = randomUUID();
  const intakeC7 = randomUUID();
  const psOk = randomUUID();
  const psFail = randomUUID();
  const intakePsOk = randomUUID();
  const intakePsFail = randomUUID();
  const poolOk = randomUUID();
  const poolFail = randomUUID();
  const dim1 = randomUUID();
  const dim2 = randomUUID();
  const batchId = randomUUID();
  const cand1 = randomUUID();
  const cand2 = randomUUID();
  const atom1 = randomUUID();
  const atom2 = randomUUID();
  const chatModelId = randomUUID();
  const opsKeyId = randomUUID();
  const opsToken = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${opsToken}` };
  const actor = { id: 'ops-mpr', roles: ['operations'] };
  const adminActor = { id: 'admin-mpr', roles: ['platform_admin'] };
  const scenes = ['CAT-RECOG', 'TYPE-MATCH', 'PWC-BUILDER'];
  const oldRoutes = new Map<string, string>();
  let app: ReturnType<typeof buildApp>;
  let categoryId = '';
  let activeFid = '';
  let requestOk = '';
  let requestFail = '';

  async function createAtomCandidate(psId: string, poolId: string, content: string, dimId: string, fid: string) {
    const candidateId = randomUUID();
    const atomId = randomUUID();
    await pool.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content, normalized,
          risk_level, risk_source, matched_words, affinity, low_affinity, aliases, status)
       VALUES ($1, $2, $3, $4, $5, $6::text, $6::text, 'low', 'ai', '[]'::jsonb, 0, FALSE, '[]'::jsonb, 'approved')`,
      [candidateId, tenantId, batchId, psId, poolId, content],
    );
    await pool.query(
      `INSERT INTO product_atom_instances
         (atom_id, tenant_id, product_space_id, pool_id, candidate_id, dimension_id, fid, content,
          normalized, aliases, risk_level, risk_source, status, reference_count, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text, $8::text, '[]'::jsonb, 'low', 'ai', 'approved', 1, now())`,
      [atomId, tenantId, psId, poolId, candidateId, dimId, fid, content],
    );
    return atomId;
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, 's-mpr-ops', 's-mpr-ops', '["operations"]'::jsonb, $2, $3, 'active')`,
      [opsKeyId, hashKey(opsToken), opsToken.slice(0, 12)],
    );
    const cat = await pool.query<{ category_id: string }>(
      "SELECT category_id FROM g1_categories WHERE status = 'active' ORDER BY category_id LIMIT 1",
    );
    categoryId = cat.rows[0]!.category_id;
    const fidRow = await pool.query<{ fid: string; field_name: string }>(
      "SELECT fid, field_name FROM g2_fields WHERE status = 'active' ORDER BY fid LIMIT 1",
    );
    activeFid = fidRow.rows[0]!.fid;

    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'ai_recognizing', $3::jsonb),
              ($4, $2, 'ai_recognizing', '{}'::jsonb),
              ($5, $2, 'stored', '{}'::jsonb),
              ($6, $2, 'stored', '{}'::jsonb)`,
      [
        intakeC1, tenantId,
        JSON.stringify({ price: '面向敏感肌的修护精华液', selling_points: '舒缓泛红提升屏障', brand: '测试品牌' }),
        intakeC7, intakePsOk, intakePsFail,
      ],
    );
    for (const [psId, intakeId] of [[psOk, intakePsOk], [psFail, intakePsFail]] as const) {
      await pool.query(
        `INSERT INTO product_spaces
           (product_space_id, tenant_id, intake_id, lifecycle, sensitive_industry, profile_snapshot)
         VALUES ($1, $2, $3, 'modeling', FALSE, '{}'::jsonb)`,
        [psId, tenantId, intakeId],
      );
    }
    const hasRoute = await pool.query("SELECT 1 FROM fp_source_routes WHERE route = 'user_input'");
    if (!hasRoute.rows[0]) {
      await pool.query(
        "INSERT INTO fp_source_routes (route, name, enabled, sort_order) VALUES ('user_input', '用户输入', TRUE, 1)",
      );
    }
    await pool.query(
      `INSERT INTO field_pools (pool_id, tenant_id, product_space_id, gate, compliant, violations,
                                target_atom_min, target_atom_max, submitted_by)
       VALUES ($1, $2, $3, 'approved', TRUE, '[]'::jsonb, 1, 10, 'ops'),
              ($4, $2, $5, 'approved', TRUE, '[]'::jsonb, 1, 10, 'ops')`,
      [poolOk, tenantId, psOk, poolFail, psFail],
    );
    for (const [dimId, name] of [[dim1, '卖点'], [dim2, '功效']] as const) {
      await pool.query(
        `INSERT INTO fp_dimensions
           (dimension_id, pool_id, field_name, role, source_route, confidence,
            source_ref, fid, definition, needs_detail, dup, status, sort_order)
         VALUES ($1, $2, $3, 'product_attribute', 'user_input', 0.9, 'synthetic', $4,
                 '定义', FALSE, FALSE, 'selected', 1)`,
        [dimId, poolOk, name, activeFid],
      );
    }
    await pool.query(
      `INSERT INTO atom_batches (batch_id, tenant_id, product_space_id, pool_id, batch_size, source,
                                 sensitive_snapshot, submitted_by)
       VALUES ($1, $2, $3, $4, 2, 'manual', FALSE, 'ops')`,
      [batchId, tenantId, psOk, poolOk],
    );
    await createAtomCandidate(psOk, poolOk, '温和不刺激', dim1, activeFid);
    await createAtomCandidate(psOk, poolOk, '修护屏障', dim2, activeFid);

    await pool.query(
      `INSERT INTO ai_models (model_id, model_code, provider, capability, status)
       VALUES ($1, $2, 'synthetic', 'chat', 'active')`,
      [chatModelId, `synthetic-mpr-${suffix}`],
    );
    for (const scene of scenes) {
      const existing = await pool.query<{ model_id: string }>(
        'SELECT model_id FROM ai_scene_routes WHERE scene = $1', [scene],
      );
      if (existing.rows[0]) {
        oldRoutes.set(scene, existing.rows[0].model_id);
        await pool.query('UPDATE ai_scene_routes SET model_id = $2 WHERE scene = $1', [scene, chatModelId]);
      } else {
        await pool.query('INSERT INTO ai_scene_routes (scene, model_id) VALUES ($1, $2)', [scene, chatModelId]);
      }
    }
    requestOk = randomUUID();
    requestFail = randomUUID();
    for (const [runId, psId] of [[requestOk, psOk], [requestFail, psFail]] as const) {
      await pool.query(
        `INSERT INTO skill_runs
           (run_id, skill_id, wf_id, tenant_id, product_space_id, status, source, input, created_by, created_at)
         VALUES ($1, 'PWC-BUILDER', 'WF-04', $2, $3, 'requested', 'restock_auto', $4::jsonb, 'system', now())`,
        [runId, tenantId, psId, JSON.stringify({ reason: 'pool_below_critical', ready_count: 0, critical: 2 })],
      );
    }
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM skill_candidates WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM skill_runs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM restock_claims WHERE request_id = ANY($1)', [[requestOk, requestFail]]);
    await pool.query('DELETE FROM restock_retry_state WHERE request_id = ANY($1)', [[requestOk, requestFail]]);
    await pool.query('DELETE FROM product_atom_instances WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM atom_candidates WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM atom_batches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM fp_dimensions WHERE pool_id = ANY($1)', [[poolOk, poolFail]]);
    await pool.query('DELETE FROM field_pools WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_spaces WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'DELETE FROM product_intake_applications WHERE intake_id = ANY($1)',
      [[intakeC1, intakeC7, intakePsOk, intakePsFail]],
    );
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [opsKeyId]);
    for (const scene of scenes) {
      const previous = oldRoutes.get(scene);
      if (previous) await pool.query('UPDATE ai_scene_routes SET model_id = $2 WHERE scene = $1', [scene, previous]);
      else await pool.query('DELETE FROM ai_scene_routes WHERE scene = $1', [scene]);
    }
    await pool.query('DELETE FROM ai_models WHERE model_id = $1', [chatModelId]);
    await pool.end();
  });

  it('invokes C1 CAT-RECOG with gates and pending c1_recognition candidate', async () => {
    const url = `/api/intakes/${intakeC1}/c1-recognition/llm-invoke`;
    const missing = await app.inject({
      method: 'POST', url: `/api/intakes/${randomUUID()}/c1-recognition/llm-invoke`, headers,
      payload: { actor },
    });
    expect(missing.statusCode).toBe(404);
    const wrongState = await app.inject({
      method: 'POST', url: `/api/intakes/${intakePsOk}/c1-recognition/llm-invoke`, headers,
      payload: { actor },
    });
    expect(wrongState.statusCode).toBe(409);
    const ok = await app.inject({ method: 'POST', url, headers, payload: { actor } });
    expect(ok.statusCode).toBe(201);
    const body = ok.json();
    expect(body).toMatchObject({
      source: 'llm_auto', model_id: chatModelId,
      candidates: [{ state: 'pending_review', target_type: 'c1_recognition' }],
    });
    const cand = await pool.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM skill_candidates WHERE candidate_id = $1', [body.candidates[0].candidate_id],
    );
    expect(Object.keys(cand.rows[0]!.payload.signals as object).length).toBeGreaterThan(0);
    expect(Array.isArray(cand.rows[0]!.payload.candidates)).toBe(true);
  });

  it('invokes C7 TYPE-MATCH with illegal fid and coverage checks', async () => {
    const url = `/api/intakes/${intakeC7}/c7/llm-resolve`;
    const missing = await app.inject({
      method: 'POST', url: `/api/intakes/${randomUUID()}/c7/llm-resolve`, headers,
      payload: { actor, category_id: categoryId, required_fids: [activeFid] },
    });
    expect(missing.statusCode).toBe(404);
    const missingCategory = await app.inject({
      method: 'POST', url, headers, payload: { actor, category_id: randomUUID(), required_fids: [] },
    });
    expect(missingCategory.statusCode).toBe(404);
    const illegal = await app.inject({
      method: 'POST', url, headers, payload: { actor, category_id: categoryId, required_fids: ['-'] },
    });
    expect(illegal.statusCode).toBe(422);
    const ok = await app.inject({
      method: 'POST', url, headers,
      payload: { actor, category_id: categoryId, required_fids: [activeFid, `zz-missing-${suffix}`, activeFid] },
    });
    expect(ok.statusCode).toBe(201);
    const body = ok.json();
    expect(body).toMatchObject({
      source: 'llm_auto', model_id: chatModelId,
      candidates: [{ state: 'pending_review', target_type: 'c7_layer4' }],
    });
    const cand = await pool.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM skill_candidates WHERE candidate_id = $1', [body.candidates[0].candidate_id],
    );
    expect(cand.rows[0]!.payload).toMatchObject({ category_id: categoryId, required_fids: [activeFid, `zz-missing-${suffix}`] });
    expect((cand.rows[0]!.payload.l4_proposals as unknown[]).length).toBe(1);
  });

  it('invokes PWC-BUILDER and restock worker with terminal failure classification', async () => {
    const url = `/api/product-spaces/${psOk}/pwc/llm-build`;
    const missing = await app.inject({
      method: 'POST', url: `/api/product-spaces/${randomUUID()}/pwc/llm-build`, headers, payload: { actor },
    });
    expect(missing.statusCode).toBe(404);
    const notReady = await app.inject({
      method: 'POST', url: `/api/product-spaces/${psFail}/pwc/llm-build`, headers, payload: { actor },
    });
    expect(notReady.statusCode).toBe(409);
    expect(notReady.json()).toEqual({ detail: 'PWC LLM build requires approved atoms spanning at least two field dimensions' });
    const ok = await app.inject({ method: 'POST', url, headers, payload: { actor } });
    expect(ok.statusCode).toBe(201);
    const body = ok.json();
    expect(body).toMatchObject({
      source: 'llm_auto', model_id: chatModelId,
      candidates: [{ state: 'pending_review', target_type: 'pwc_combo' }],
    });
    expect(body.candidates.length).toBe(1);

    const run = await app.inject({
      method: 'POST', url: '/api/admin/restock/run', payload: { actor: adminActor },
    });
    expect(run.statusCode).toBe(200);
    const report = run.json();
    expect(report).toMatchObject({ honor_backoff: false });
    expect(report.runs[requestOk]).toMatchObject({ status: 'succeeded', candidates: 1 });
    expect(report.runs[requestFail]).toMatchObject({ status: 'failed', reason: 'PwcBuildNotReady' });
    const failed = await pool.query<{ status: string; source: string; error: string; input: Record<string, unknown> }>(
      "SELECT status, source, error, input FROM skill_runs WHERE tenant_id = $1 AND status = 'failed'",
      [tenantId],
    );
    expect(failed.rows[0]).toMatchObject({ status: 'failed', source: 'llm_auto' });
    expect(failed.rows[0]!.input).toEqual({ restock_request_id: requestFail });
    const audits = await pool.query<{ action: string }>(
      "SELECT action FROM audit_logs WHERE tenant_id = $1 AND action LIKE 'skill7.restock_%' ORDER BY action",
      [tenantId],
    );
    expect(audits.rows.map((r) => r.action)).toEqual(['skill7.restock_delivered', 'skill7.restock_failed']);
  });
});
