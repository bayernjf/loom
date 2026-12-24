import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('field plan and atom expand LLM invoke routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-le-${suffix}`;
  const intake0 = randomUUID();
  const intake1 = randomUUID();
  const intake2 = randomUUID();
  const intake3 = randomUUID();
  const psPlan = randomUUID();
  const psBlocked = randomUUID();
  const psExpand = randomUUID();
  const psReached = randomUUID();
  const poolBlocked = randomUUID();
  const poolExpand = randomUUID();
  const poolReached = randomUUID();
  const dim1 = randomUUID();
  const dim2 = randomUUID();
  const atomId = randomUUID();
  const batchId = randomUUID();
  const atomCandId = randomUUID();
  const chatModelId = randomUUID();
  const embedModelId = randomUUID();
  const opsKeyId = randomUUID();
  const reviewerKeyId = randomUUID();
  const opsToken = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const reviewerToken = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${opsToken}` };
  const actor = { id: 'ops-le', roles: ['operations'] };
  const fidA = `zz_fa_${suffix}`;
  const fidB = `zz_fb_${suffix}`;
  const scenes = ['DIM-MERGE', 'CONFLICT-PRECHECK', 'ATOM-AFFINITY'];
  const oldRoutes = new Map<string, string>();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    for (const [keyId, staffId, role, token] of [
      [opsKeyId, 's-le-ops', 'operations', opsToken],
      [reviewerKeyId, 's-le-rev', 'product_reviewer', reviewerToken],
    ] as const) {
      await pool.query(
        `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
         VALUES ($1, $2, $2, $3::jsonb, $4, $5, 'active')`,
        [keyId, staffId, JSON.stringify([role]), hashKey(token), token.slice(0, 12)],
      );
    }
    const inserts: Array<[string, string, boolean, string]> = [
      [psPlan, intake0, false, 'general'], [psBlocked, intake1, false, 'general'],
      [psExpand, intake2, false, 'general'], [psReached, intake3, false, 'general'],
    ];
    for (const [psId, intakeId, sensitive, tag] of inserts) {
      await pool.query(
        `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
         VALUES ($1, $2, 'stored', '{}'::jsonb)`, [intakeId, tenantId],
      );
      await pool.query(
        `INSERT INTO product_spaces
           (product_space_id, tenant_id, intake_id, lifecycle, sensitive_industry,
            industry_tag, profile_snapshot)
         VALUES ($1, $2, $3, 'modeling', $4, $5, $6::jsonb)`,
        [psId, tenantId, intakeId, sensitive, tag, JSON.stringify({ [fidA]: '合成面霜', [fidB]: '保湿' })],
      );
    }
    for (const [fid, name] of [[fidA, '字段A'], [fidB, '字段B']]) {
      await pool.query(
        "INSERT INTO g2_fields (fid, cat, field_name, status) VALUES ($1, 'common', $2, 'active')",
        [fid, name],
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
       VALUES ($1, $2, $3, 'pending_gate', TRUE, '[]'::jsonb, 1, 10, 'ops')`,
      [poolBlocked, tenantId, psBlocked],
    );
    await pool.query(
      `INSERT INTO field_pools (pool_id, tenant_id, product_space_id, gate, compliant, violations,
                                target_atom_min, target_atom_max, submitted_by)
       VALUES ($1, $2, $3, 'approved', TRUE, '[]'::jsonb, 1, 10, 'ops'),
              ($4, $2, $5, 'approved', TRUE, '[]'::jsonb, 1, 1, 'ops')`,
      [poolExpand, tenantId, psExpand, poolReached, psReached],
    );
    for (const [poolId, dimensionId, fieldName, sortOrder] of [
      [poolExpand, dim1, '维度一', 1], [poolExpand, dim2, '维度二', 2],
    ] as const) {
      await pool.query(
        `INSERT INTO fp_dimensions
           (dimension_id, pool_id, field_name, role, source_route, confidence,
            source_ref, fid, definition, needs_detail, dup, status, sort_order)
         VALUES ($1, $2, $3, 'product_attribute', 'user_input', 0.9, 'synthetic', $4,
                 '定义', FALSE, FALSE, 'selected', $5)`,
        [dimensionId, poolId, fieldName, fidA, sortOrder],
      );
    }
    await pool.query(
      `INSERT INTO atom_batches (batch_id, tenant_id, product_space_id, pool_id, batch_size, source,
                                 sensitive_snapshot, submitted_by)
       VALUES ($1, $2, $3, $4, 1, 'manual', FALSE, 'ops')`,
      [batchId, tenantId, psReached, poolReached],
    );
    await pool.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content, normalized,
          risk_level, risk_source, matched_words, affinity, low_affinity, aliases, status)
       VALUES ($1, $2, $3, $4, $5, '已有原子', '已有原子', 'low', 'ai', '[]'::jsonb,
               0, FALSE, '[]'::jsonb, 'approved')`,
      [atomCandId, tenantId, batchId, psReached, poolReached],
    );
    await pool.query(
      `INSERT INTO product_atom_instances
         (atom_id, tenant_id, product_space_id, pool_id, candidate_id, dimension_id, fid, content,
          normalized, aliases, risk_level, risk_source, status, reference_count, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, '已有原子', '已有原子', '[]'::jsonb,
               'low', 'ai', 'approved', 1, now())`,
      [atomId, tenantId, psReached, poolReached, atomCandId, dim1, fidA],
    );
    await pool.query(
      `INSERT INTO ai_models (model_id, model_code, provider, capability, status)
       VALUES ($1, $2, 'synthetic', 'chat', 'active'),
              ($3, $4, 'synthetic', 'embedding', 'active')`,
      [chatModelId, `synthetic-chat-${suffix}`, embedModelId, `synthetic-embed-${suffix}`],
    );
    for (const scene of scenes) {
      const modelId = scene === 'ATOM-AFFINITY' ? embedModelId : chatModelId;
      const existing = await pool.query<{ model_id: string }>(
        'SELECT model_id FROM ai_scene_routes WHERE scene = $1', [scene],
      );
      if (existing.rows[0]) {
        oldRoutes.set(scene, existing.rows[0].model_id);
        await pool.query('UPDATE ai_scene_routes SET model_id = $2 WHERE scene = $1', [scene, modelId]);
      } else {
        await pool.query('INSERT INTO ai_scene_routes (scene, model_id) VALUES ($1, $2)', [scene, modelId]);
      }
    }
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM skill_candidates WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM skill_runs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_atom_instances WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM atom_candidates WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM atom_batches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM fp_dimensions WHERE pool_id = ANY($1)', [[poolBlocked, poolExpand, poolReached]]);
    await pool.query('DELETE FROM field_pools WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_spaces WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = ANY($1)', [[intake0, intake1, intake2, intake3]]);
    await pool.query('DELETE FROM g2_fields WHERE fid = ANY($1)', [[fidA, fidB]]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, reviewerKeyId]]);
    for (const scene of scenes) {
      const previous = oldRoutes.get(scene);
      if (previous) await pool.query('UPDATE ai_scene_routes SET model_id = $2 WHERE scene = $1', [scene, previous]);
      else await pool.query('DELETE FROM ai_scene_routes WHERE scene = $1', [scene]);
    }
    await pool.query('DELETE FROM ai_models WHERE model_id = ANY($1)', [[chatModelId, embedModelId]]);
    await pool.end();
  });

  it('invokes DIM-MERGE field plan with gates, strict validation and pending candidate', async () => {
    const url = `/api/product-spaces/${psPlan}/field-pools/llm-plan`;
    const unauth = await app.inject({ method: 'POST', url, payload: { actor } });
    expect(unauth.statusCode).toBe(401);
    const forbidden = await app.inject({
      method: 'POST', url, headers: { authorization: `Bearer ${reviewerToken}` }, payload: { actor },
    });
    expect(forbidden.statusCode).toBe(403);
    const missing = await app.inject({
      method: 'POST', url: `/api/product-spaces/${randomUUID()}/field-pools/llm-plan`, headers, payload: { actor },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'product space not found' });
    const blocked = await app.inject({
      method: 'POST', url: `/api/product-spaces/${psBlocked}/field-pools/llm-plan`, headers, payload: { actor },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toEqual({ detail: 'LLM field plan only allowed when no pool exists or the pool was rejected' });
    const badRange = await app.inject({
      method: 'POST', url, headers, payload: { actor, target_atom_min: 9, target_atom_max: 3 },
    });
    expect(badRange.statusCode).toBe(409);

    const ok = await app.inject({
      method: 'POST', url, headers, payload: { actor, target_atom_min: 5, target_atom_max: 8 },
    });
    expect(ok.statusCode).toBe(201);
    const body = ok.json();
    expect(body).toMatchObject({
      source: 'llm_auto', model_id: chatModelId,
      candidates: [{ state: 'pending_review', target_type: 'field_plan' }],
    });
    expect(body.input_tokens).toBeGreaterThanOrEqual(1);
    expect(body.output_tokens).toBeGreaterThanOrEqual(1);
    const cand = await pool.query<{ payload: Record<string, unknown>; state: string }>(
      'SELECT payload, state FROM skill_candidates WHERE candidate_id = $1', [body.candidates[0].candidate_id],
    );
    expect(cand.rows[0]!.state).toBe('pending_review');
    const payload = cand.rows[0]!.payload as {
      target_atom_min: number; target_atom_max: number; dimensions: Array<Record<string, unknown>>;
    };
    expect(payload.target_atom_min).toBe(5);
    expect(payload.target_atom_max).toBe(8);
    expect(payload.dimensions.length).toBeGreaterThanOrEqual(3);
    expect(payload.dimensions.length).toBeLessThanOrEqual(8);
    expect(payload.dimensions.every((d) => typeof d.field_name === 'string' && d.field_name.length > 0)).toBe(true);
    expect(payload.dimensions.every((d) => typeof d.source_ref === 'string' && d.source_ref.trim())).toBe(true);
    const run = await pool.query<{ source: string; model_id: string }>(
      'SELECT source, model_id FROM skill_runs WHERE run_id = $1', [body.run_id],
    );
    expect(run.rows[0]).toEqual({ source: 'llm_auto', model_id: chatModelId });
  });

  it('invokes CONFLICT-PRECHECK plus ATOM-AFFINITY expand with pre-gates and local clusters', async () => {
    const url = `/api/product-spaces/${psExpand}/atom-batches/llm-expand`;
    const missing = await app.inject({
      method: 'POST', url: `/api/product-spaces/${randomUUID()}/atom-batches/llm-expand`, headers,
      payload: { actor },
    });
    expect(missing.statusCode).toBe(404);
    const noPool = await app.inject({
      method: 'POST', url: `/api/product-spaces/${psPlan}/atom-batches/llm-expand`, headers,
      payload: { actor },
    });
    expect(noPool.statusCode).toBe(404);
    expect(noPool.json()).toEqual({ detail: 'field pool not found' });
    const pendingPool = await app.inject({
      method: 'POST', url: `/api/product-spaces/${psBlocked}/atom-batches/llm-expand`, headers,
      payload: { actor },
    });
    expect(pendingPool.statusCode).toBe(409);
    expect(pendingPool.json()).toEqual({ detail: 'atoms LLM expand only under an approved FieldPool' });
    const reached = await app.inject({
      method: 'POST', url: `/api/product-spaces/${psReached}/atom-batches/llm-expand`, headers,
      payload: { actor },
    });
    expect(reached.statusCode).toBe(409);
    expect(reached.json()).toEqual({ detail: 'approved atoms 1 reached target 1 (Q15)' });

    const ok = await app.inject({
      method: 'POST', url, headers, payload: { actor, batch_size: 3 },
    });
    expect(ok.statusCode).toBe(201);
    const body = ok.json();
    expect(body).toMatchObject({
      source: 'llm_auto', model_id: chatModelId,
      candidates: [{ state: 'pending_review', target_type: 'atom_batch' }],
    });
    const cand = await pool.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM skill_candidates WHERE candidate_id = $1', [body.candidates[0].candidate_id],
    );
    const payload = cand.rows[0]!.payload as {
      batch_size: number; items: Array<Record<string, unknown>>; _embeddings: Record<string, unknown>;
    };
    expect(payload.batch_size).toBe(3);
    expect(payload.items).toHaveLength(3);
    expect(payload.items.every((item) => item.affinity === null)).toBe(true);
    expect(payload.items[0]!.dimension_id).toBe(dim1);
    expect(payload.items[0]!.cluster_id).toBeTruthy();
    expect(payload.items[0]!.cluster_id).toBe(payload.items[1]!.cluster_id);
    expect(payload.items[2]!.dimension_id).toBe(dim2);
    expect(payload.items[2]!.cluster_id).toBeNull();
    expect(Object.keys(payload._embeddings)).toHaveLength(3);
    const run = await pool.query<{ source: string; model_id: string }>(
      'SELECT source, model_id FROM skill_runs WHERE run_id = $1', [body.run_id],
    );
    expect(run.rows[0]).toEqual({ source: 'llm_auto', model_id: chatModelId });
  });
});
