import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('content generate and regenerate routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-cg-${suffix}`;
  const finalArticle = `zz-fa-${suffix}`;
  const finalVideo = `zz-fv-${suffix}`;
  const finalRevoked = `zz-fr-${suffix}`;
  const psArticle = randomUUID();
  const psVideo = randomUUID();
  const psRevoked = randomUUID();
  const modelId = randomUUID();
  const opsKeyId = randomUUID();
  const reviewerKeyId = randomUUID();
  const opsToken = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const reviewerToken = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const scenes = ['ARTICLE-GEN', 'ARTICLE-QC', 'ARTICLE-SEMANTIC-CHECK', 'VIDEO-GEN'];
  const oldRoutes = new Map<string, string>();
  const snapshotId = randomUUID();
  let app: ReturnType<typeof buildApp>;
  const opsHeaders = { authorization: `Bearer ${opsToken}` };
  const opsActor = { id: 'ops-gen', roles: ['operations'] };

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    for (const [keyId, staffId, role, token] of [
      [opsKeyId, 's-gen-ops', 'operations', opsToken],
      [reviewerKeyId, 's-gen-rev', 'product_reviewer', reviewerToken],
    ] as const) {
      await pool.query(
        `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
         VALUES ($1, $2, $2, $3::jsonb, $4, $5, 'active')`,
        [keyId, staffId, JSON.stringify([role]), hashKey(token), token.slice(0, 12)],
      );
    }
    const lang = await pool.query<{ code: string }>("SELECT code FROM content_languages WHERE code = 'zh-CN'");
    if (!lang.rows[0]) {
      await pool.query(
        "INSERT INTO content_languages (code, name, markets, status) VALUES ('zh-CN', '简体中文', '[]'::jsonb, 'active')",
      );
    }
    for (const [finalId, psId, country] of [
      [finalArticle, psArticle, 'US'], [finalVideo, psVideo, 'US'], [finalRevoked, psRevoked, 'US'],
    ] as const) {
      await pool.query(
        `INSERT INTO final_content_whitelists
           (final_id, tenant_id, product_space_id, pws_id, pwc_id, pcp_id,
            csp_package_id, cstp_package_id, cep_package_id, platform, slot_id,
            goal, country, score_detail, guards, guards_passed, publish_status, issued_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'tiktok', $10,
                 'ENGAGEMENT', $11, '{}'::jsonb, '{}'::jsonb, true, 'published', 'tester', now())`,
        [
          finalId, tenantId, psId, randomUUID(), randomUUID(), randomUUID(),
          randomUUID(), randomUUID(), randomUUID(), randomUUID(), country,
        ],
      );
    }
    await pool.query(
      `INSERT INTO fcw_snapshots
         (snapshot_id, final_id, tenant_id, product_space_id, version, status, is_active,
          platform, slot_id, goal, country, snapshot)
       VALUES ($1, $2, $3, $4, 'v1', 'revoked', false, 'tiktok', $5, 'ENGAGEMENT', 'US', '{}'::jsonb)`,
      [snapshotId, finalRevoked, tenantId, psRevoked, randomUUID()],
    );
    await pool.query(
      `INSERT INTO ai_models (model_id, model_code, provider, capability, status)
       VALUES ($1, $2, 'synthetic', 'chat', 'active')`,
      [modelId, `synthetic-gen-${suffix}`],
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
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM skill_runs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM content_products WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM fcw_snapshots WHERE snapshot_id = $1', [snapshotId]);
    await pool.query('DELETE FROM final_content_whitelists WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, reviewerKeyId]]);
    for (const scene of scenes) {
      const previous = oldRoutes.get(scene);
      if (previous) await pool.query('UPDATE ai_scene_routes SET model_id = $2 WHERE scene = $1', [scene, previous]);
      else await pool.query('DELETE FROM ai_scene_routes WHERE scene = $1', [scene]);
    }
    await pool.query('DELETE FROM ai_models WHERE model_id = $1', [modelId]);
    await pool.end();
  });

  it('generates article with reviews, guards auth/duplicate/language/revoked and regenerates', async () => {
    const generateUrl = '/api/content/generate';
    const unauth = await app.inject({ method: 'POST', url: generateUrl, payload: { final_id: finalArticle, actor: opsActor } });
    expect(unauth.statusCode).toBe(401);
    const forbidden = await app.inject({
      method: 'POST', url: generateUrl, headers: { authorization: `Bearer ${reviewerToken}` },
      payload: { final_id: finalArticle, actor: opsActor },
    });
    expect(forbidden.statusCode).toBe(403);
    const missing = await app.inject({
      method: 'POST', url: generateUrl, headers: opsHeaders, payload: { final_id: 'ghost-final', actor: opsActor },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'final content whitelist not found' });
    const badKind = await app.inject({
      method: 'POST', url: generateUrl, headers: opsHeaders,
      payload: { final_id: finalArticle, kind: 'podcast', actor: opsActor },
    });
    expect(badKind.statusCode).toBe(422);
    expect(badKind.json()).toEqual({ detail: 'content kind not implemented' });
    const badLang = await app.inject({
      method: 'POST', url: generateUrl, headers: opsHeaders,
      payload: { final_id: finalArticle, language: 'zz-ZZ', actor: opsActor },
    });
    expect(badLang.statusCode).toBe(422);
    expect(badLang.json()).toEqual({ detail: 'language not eligible for this final' });
    const revoked = await app.inject({
      method: 'POST', url: generateUrl, headers: opsHeaders, payload: { final_id: finalRevoked, actor: opsActor },
    });
    expect(revoked.statusCode).toBe(409);
    expect(revoked.json()).toEqual({ detail: 'final content whitelist revoked' });

    const created = await app.inject({
      method: 'POST', url: generateUrl, headers: opsHeaders, payload: { final_id: finalArticle, actor: opsActor },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json();
    expect(body).toMatchObject({
      final_id: finalArticle, tenant_id: tenantId, product_space_id: psArticle,
      status: 'review', kind: 'article', language: 'zh-CN', quality_score: 0.92,
    });
    expect(body.body).toContain('synthetic 内容标题');
    expect(body.review_hits.semantic).toEqual({ checked: true, findings: [] });
    const runs = await pool.query(
      'SELECT skill_id FROM skill_runs WHERE tenant_id = $1 AND product_space_id = $2 ORDER BY skill_id',
      [tenantId, psArticle],
    );
    expect(runs.rows.map((row) => row.skill_id)).toEqual(['ARTICLE-GEN', 'ARTICLE-QC', 'ARTICLE-SEMANTIC-CHECK']);

    const duplicate = await app.inject({
      method: 'POST', url: generateUrl, headers: opsHeaders, payload: { final_id: finalArticle, actor: opsActor },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ detail: 'content already exists for this final, language and kind' });

    await pool.query("UPDATE content_products SET status = 'revising' WHERE content_id = $1", [body.content_id]);
    const regenUrl = `/api/content/${body.content_id}/regenerate`;
    const regen = await app.inject({
      method: 'POST', url: regenUrl, headers: opsHeaders, payload: { actor: opsActor },
    });
    expect(regen.statusCode).toBe(200);
    expect(regen.json()).toMatchObject({ content_id: body.content_id, status: 'review', regenerate_count: 1 });
    expect(regen.json().body).toContain('synthetic 内容标题');
    const regenAgain = await app.inject({
      method: 'POST', url: regenUrl, headers: opsHeaders, payload: { actor: opsActor },
    });
    expect(regenAgain.statusCode).toBe(422);
    expect(regenAgain.json()).toEqual({ detail: 'regeneration only allowed in revising state' });
    const missingRegen = await app.inject({
      method: 'POST', url: `/api/content/${randomUUID()}/regenerate`, headers: opsHeaders, payload: { actor: opsActor },
    });
    expect(missingRegen.statusCode).toBe(404);
    expect(missingRegen.json()).toEqual({ detail: 'content not found' });
  });

  it('generates video by writing video_ref without text review or QC', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/content/generate', headers: opsHeaders,
      payload: { final_id: finalVideo, kind: 'video', actor: opsActor },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json();
    expect(body).toMatchObject({
      final_id: finalVideo, status: 'review', kind: 'video', language: 'zh-CN',
      body: `synthetic:video:${finalVideo}:zh-CN`, review_hits: {}, quality_score: null,
    });
    const runs = await pool.query(
      'SELECT skill_id FROM skill_runs WHERE tenant_id = $1 AND product_space_id = $2',
      [tenantId, psVideo],
    );
    expect(runs.rows.map((row) => row.skill_id)).toEqual(['VIDEO-GEN']);
  });
});
