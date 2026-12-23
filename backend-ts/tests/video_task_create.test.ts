import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('video generation task create route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-vc-${suffix}`;
  const keyId = randomUUID();
  const staffId = `zz-vc-staff-${suffix}`;
  const token = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${token}` };
  const contentId = randomUUID();
  const contentNoFinal = randomUUID();
  const contentChatRoute = randomUUID();
  const videoModelId = randomUUID();
  const chatModelId = randomUUID();
  let appOff: ReturnType<typeof buildApp>;
  let appOn: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    appOff = buildApp({ pool, staffAuthEnabled: false });
    appOn = buildApp({ pool, staffAuthEnabled: false, slaJobs: { videoRealEnabled: true } });
    await appOff.ready();
    await appOn.ready();
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz video creator', '["operations"]'::jsonb, $3, $4, 'active')`,
      [keyId, staffId, hashKey(token), token.slice(0, 12)],
    );
    for (const [id, finalId] of [[contentId, randomUUID()], [contentNoFinal, ''], [contentChatRoute, randomUUID()]] as const) {
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform, kind, language, body, review_hits, status)
         VALUES ($1, $2, $3, $4, 'ENGAGEMENT', 'x_platform', 'video', 'zh-CN', 'old body', '[]'::jsonb, 'ready_for_publish')`,
        [id, tenantId, randomUUID(), finalId],
      );
    }
    await pool.query(
      `INSERT INTO ai_models (model_id, model_code, provider, status, capability)
       VALUES ($1, $2, 'agnes', 'active', 'video'), ($3, $4, 'test', 'active', 'chat')`,
      [videoModelId, `agnes-video-${suffix}`, chatModelId, `chat-model-${suffix}`],
    );
    await pool.query(
      `INSERT INTO ai_scene_routes (scene, model_id) VALUES ('VIDEO-GEN', $1)
       ON CONFLICT (scene) DO UPDATE SET model_id = EXCLUDED.model_id`,
      [videoModelId],
    );
  });

  afterAll(async () => {
    await appOff?.close();
    await appOn?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM video_generation_tasks WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM content_products WHERE tenant_id = $1', [tenantId]);
    await pool.query("DELETE FROM ai_scene_routes WHERE scene = 'VIDEO-GEN'");
    await pool.query('DELETE FROM ai_models WHERE model_id = ANY($1)', [[videoModelId, chatModelId]]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  it('enforces gate, staff token, params, route capability and one-open-task constraint', async () => {
    const base = { mode: 'text', prompt: 'a red cube turning', seconds: 4, size: '720P', aspect_ratio: '16:9' };
    const gateClosed = await appOff.inject({
      method: 'POST', url: `/api/admin/content/${contentId}/video-generation-tasks`, headers, payload: base,
    });
    expect(gateClosed.statusCode).toBe(409);
    expect(gateClosed.json()).toEqual({ detail: 'real video generation is disabled' });

    const unauth = await appOn.inject({
      method: 'POST', url: `/api/admin/content/${contentId}/video-generation-tasks`, payload: base,
    });
    expect(unauth.statusCode).toBe(401);

    const missingId = randomUUID();
    const missing = await appOn.inject({
      method: 'POST', url: `/api/admin/content/${missingId}/video-generation-tasks`, headers, payload: base,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: `content not found: ${missingId}` });

    const noFinal = await appOn.inject({
      method: 'POST', url: `/api/admin/content/${contentNoFinal}/video-generation-tasks`, headers, payload: base,
    });
    expect(noFinal.statusCode).toBe(422);
    expect(noFinal.json()).toEqual({ detail: 'content has no final_id; issue the FCW before generating video' });

    for (const [patch, message] of [
      [{ mode: 'bad' }, 'mode must be one of text, keyframe, reference'],
      [{ seconds: 3 }, 'seconds must be between 4 and 12'],
      [{ size: '4K' }, 'size must be one of 720P, 1080P, 1K, 2K'],
      [{ aspect_ratio: '2:1' }, 'aspect_ratio must be one of 21:9, 16:9, 4:3, 1:1, 3:4, 9:16'],
      [{ prompt: '   ' }, 'prompt must not be empty'],
    ] as const) {
      const res = await appOn.inject({
        method: 'POST', url: `/api/admin/content/${contentId}/video-generation-tasks`, headers,
        payload: { ...base, ...patch },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ detail: message });
    }

    const created = await appOn.inject({
      method: 'POST', url: `/api/admin/content/${contentId}/video-generation-tasks`, headers,
      payload: { ...base, prompt: '  a red cube turning  ' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      content_id: contentId, tenant_id: tenantId, provider: 'agnes',
      model_code: `agnes-video-${suffix}`, mode: 'text', prompt: 'a red cube turning',
      seconds: 4, size: '720P', aspect_ratio: '16:9', status: 'pending_approval',
      created_by: staffId,
    });
    const taskId = created.json().task_id;

    const duplicate = await appOn.inject({
      method: 'POST', url: `/api/admin/content/${contentId}/video-generation-tasks`, headers, payload: base,
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ detail: `content ${contentId} already has an open video generation task` });

    await pool.query("UPDATE ai_scene_routes SET model_id = $1 WHERE scene = 'VIDEO-GEN'", [chatModelId]);
    const wrongCapability = await appOn.inject({
      method: 'POST', url: `/api/admin/content/${contentChatRoute}/video-generation-tasks`, headers, payload: base,
    });
    expect(wrongCapability.statusCode).toBe(409);
    expect(wrongCapability.json()).toEqual({
      detail: "model routed to scene 'VIDEO-GEN' has capability 'chat', expected 'video'",
    });

    const audit = await pool.query('SELECT action, detail FROM audit_logs WHERE entity_id = $1', [taskId]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      action: 'video_task.create',
      detail: { content_id: contentId, mode: 'text', model_code: `agnes-video-${suffix}` },
    });
  });
});
