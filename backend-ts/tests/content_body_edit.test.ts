import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('client manual content body edit route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-eb-${suffix}`;
  const tokenId = randomUUID();
  const secret = `loom_client_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${secret}` };
  const revisingId = randomUUID();
  const reviewId = randomUUID();
  const riskId = randomUUID();
  const modelId = randomUUID();
  const wordId = randomUUID();
  const banWord = `zzban${suffix}`;
  const scenes = ['ARTICLE-QC', 'ARTICLE-SEMANTIC-CHECK'];
  let app: ReturnType<typeof buildApp>;
  const oldRoutes = new Map<string, string>();

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO client_access_tokens (token_id, tenant_id, client_name, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz-eb-client', $3, $4, 'active')`,
      [tokenId, tenantId, hashKey(secret), secret.slice(0, 12)],
    );
    for (const [id, status] of [[revisingId, 'revising'], [reviewId, 'review'], [riskId, 'revising']] as const) {
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform, language, body,
            review_hits, status, regenerate_count)
         VALUES ($1, $2, $3, $4, 'sales', 'tiktok', 'zh-CN', 'old body', '{}'::jsonb, $5, 0)`,
        [id, tenantId, randomUUID(), randomUUID(), status],
      );
    }
    await pool.query(
      `INSERT INTO ai_models (model_id, model_code, provider, capability, status)
       VALUES ($1, $2, 'synthetic', 'chat', 'active')`,
      [modelId, `synthetic-edit-${suffix}`],
    );
    for (const scene of scenes) {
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
    await pool.query(
      `INSERT INTO compliance_wordlist
         (entry_id, word, level, action, country, layer, status, activated_at)
       VALUES ($1, $2, 'critical', 'ban', NULL, 'base', 'active', now())`,
      [wordId, banWord],
    );
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM skill_runs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM content_products WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM client_access_tokens WHERE token_id = $1', [tokenId]);
    await pool.query('DELETE FROM compliance_wordlist WHERE entry_id = $1', [wordId]);
    for (const scene of scenes) {
      const previous = oldRoutes.get(scene);
      if (previous) await pool.query('UPDATE ai_scene_routes SET model_id = $2 WHERE scene = $1', [scene, previous]);
      else await pool.query('DELETE FROM ai_scene_routes WHERE scene = $1', [scene]);
    }
    await pool.query('DELETE FROM ai_models WHERE model_id = $1', [modelId]);
    await pool.end();
  });

  it('reruns semantic review and QC without changing regenerate_count', async () => {
    const url = `/api/content/${revisingId}/body?tenant_id=${tenantId}`;
    const payload = { body: '客户人工改写后的全新正文。', actor: { id: 'cust-1', roles: [] } };
    const res = await app.inject({ method: 'PATCH', url, headers, payload });
    expect(res.statusCode).toBe(200);
    const view = res.json();
    expect(view).toMatchObject({
      content_id: revisingId, status: 'review', body: '客户人工改写后的全新正文。',
      regenerate_count: 0, quality_score: 0.92,
    });
    expect(view.review_hits).toMatchObject({
      block_required: false,
      semantic: { checked: true, findings: [] },
      construction: { checked: false, error: 'fcw_missing' },
      country_rules: { checked: false, error: 'fcw_missing' },
    });
    const runs = await pool.query('SELECT skill_id FROM skill_runs WHERE tenant_id = $1 ORDER BY skill_id', [tenantId]);
    expect(runs.rows.map((row) => row.skill_id)).toEqual(['ARTICLE-QC', 'ARTICLE-SEMANTIC-CHECK']);
    const audit = await pool.query(
      "SELECT action FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2 AND action = 'content.body_edited'",
      [tenantId, revisingId],
    );
    expect(audit.rows).toHaveLength(1);
  });

  it('guards auth, tenant/state/body and reruns wordlist plus semantic markers', async () => {
    await pool.query("UPDATE content_products SET status = 'revising' WHERE content_id = $1", [revisingId]);
    const payload = { body: 'x', actor: { id: 'cust-1', roles: [] } };
    const unauth = await app.inject({
      method: 'PATCH', url: `/api/content/${reviewId}/body?tenant_id=${tenantId}`, payload,
    });
    expect(unauth.statusCode).toBe(401);

    const wrongState = await app.inject({
      method: 'PATCH', url: `/api/content/${reviewId}/body?tenant_id=${tenantId}`, headers, payload,
    });
    expect(wrongState.statusCode).toBe(409);
    expect(wrongState.json()).toEqual({ detail: 'content is not in an editable state' });

    const blank = await app.inject({
      method: 'PATCH', url: `/api/content/${revisingId}/body?tenant_id=${tenantId}`, headers,
      payload: { ...payload, body: '   ' },
    });
    expect(blank.statusCode).toBe(422);
    expect(blank.json()).toEqual({ detail: 'edited body must not be empty' });

    const missing = await app.inject({
      method: 'PATCH', url: `/api/content/${randomUUID()}/body?tenant_id=${tenantId}`, headers, payload,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'content not found' });

    const risky = await app.inject({
      method: 'PATCH', url: `/api/content/${riskId}/body?tenant_id=${tenantId}`, headers,
      payload: { ...payload, body: `人工正文包含 ${banWord} 与 [SEMANTIC_RISK] 哨兵。` },
    });
    expect(risky.statusCode).toBe(200);
    const view = risky.json();
    expect(view.status).toBe('review');
    expect(view.review_hits.block_required).toBe(true);
    expect(view.review_hits.bans.some((hit: { word: string }) => hit.word === banWord)).toBe(true);
    expect(view.review_hits.semantic.checked).toBe(true);
    expect(view.review_hits.semantic.findings.map((f: { code: string }) => f.code)).toEqual(['unsubstantiated_claim']);
  });
});
