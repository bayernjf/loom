import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { createFernetCipher } from '../src/core/model_registry/crypto.js';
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
  const modelApproveUrl = (id: string) => `/api/admin/video-generation-tasks/${id}/approve`;
  const modelSyncUrl = (id: string) => `/api/admin/video-generation-tasks/${id}/sync`;
  const contentId = randomUUID();
  const contentNoFinal = randomUUID();
  const contentChatRoute = randomUUID();
  const videoModelId = randomUUID();
  const chatModelId = randomUUID();
  const masterKey = `test-master-${suffix}`;
  let fetchHandler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = async () => new Response('{}');
  const videoFetch = ((input: RequestInfo | URL, init?: RequestInit) => fetchHandler(input, init)) as typeof fetch;
  let appOff: ReturnType<typeof buildApp>;
  let appOn: ReturnType<typeof buildApp>;
  let oldConfigValue: unknown = null;
  let hadConfig = false;

  beforeAll(async () => {
    process.env.LOOM_MASTER_KEY = masterKey;
    process.env.LOOM_LLM_BASE_URL_AGNES = 'https://video.example/v1';
    const cfg = await pool.query("SELECT value FROM config_items WHERE key = 'content.video_real_daily_seconds_cap'");
    if (cfg.rows[0]) { hadConfig = true; oldConfigValue = cfg.rows[0].value; }
    appOff = buildApp({ pool, staffAuthEnabled: false, videoFetch });
    appOn = buildApp({ pool, staffAuthEnabled: false, slaJobs: { videoRealEnabled: true }, videoFetch });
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
    const encryptedKey = createFernetCipher(masterKey).encrypt('sk-video-secret');
    await pool.query(
      `INSERT INTO ai_model_keys (key_id, model_id, ciphertext, fingerprint, status)
       VALUES ($1, $2, $3, '****', 'active')`,
      [randomUUID(), videoModelId, Buffer.from(encryptedKey, 'utf8')],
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
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM video_generation_tasks WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM content_products WHERE tenant_id = $1', [tenantId]);
    await pool.query("DELETE FROM ai_scene_routes WHERE scene = 'VIDEO-GEN'");
    await pool.query('DELETE FROM ai_model_keys WHERE model_id = ANY($1)', [[videoModelId, chatModelId]]);
    await pool.query('DELETE FROM ai_models WHERE model_id = ANY($1)', [[videoModelId, chatModelId]]);
    if (hadConfig) {
      await pool.query("UPDATE config_items SET value = $1::jsonb WHERE key = 'content.video_real_daily_seconds_cap'", [JSON.stringify(oldConfigValue)]);
    } else {
      await pool.query("DELETE FROM config_items WHERE key = 'content.video_real_daily_seconds_cap'");
    }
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

  it('approves, polls to completion, handles failure and daily cap', async () => {
    await pool.query("UPDATE ai_scene_routes SET model_id = $1 WHERE scene = 'VIDEO-GEN'", [videoModelId]);
    const insertTask = async (status: string, extra: Partial<{ vendor_video_id: string; polls: number; approved_at: boolean }> = {}) => {
      const taskId = randomUUID();
      const taskContentId = randomUUID();
      const finalId = randomUUID();
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform, kind, language, body, review_hits, status)
         VALUES ($1, $2, $3, $4, 'ENGAGEMENT', 'x_platform', 'video', 'zh-CN', 'old body', '[]'::jsonb, 'ready_for_publish')`,
        [taskContentId, tenantId, randomUUID(), finalId],
      );
      await pool.query(
        `INSERT INTO video_generation_tasks
           (task_id, content_id, final_id, tenant_id, provider, model_code, mode, prompt,
            seconds, size, aspect_ratio, status, vendor_video_id, approved_by,
            approved_at, polls, created_by)
         VALUES ($1, $2, $3, $4, 'agnes', $5, 'text', 'a red cube turning',
                 4, '720P', '16:9', $6, $7, $8,
                 CASE WHEN $9 THEN now() ELSE NULL END, $10, $8)`,
        [
          taskId, taskContentId, finalId, tenantId, `agnes-video-${suffix}`, status,
          extra.vendor_video_id ?? null, staffId, extra.approved_at ?? false, extra.polls ?? 0,
        ],
      );
      return taskId;
    };

    const gateOff = await appOff.inject({ method: 'POST', url: modelApproveUrl(await insertTask('pending_approval')), headers });
    expect(gateOff.statusCode).toBe(409);
    expect(gateOff.json()).toEqual({ detail: 'real video generation is disabled' });

    const pendingId = await insertTask('pending_approval');
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    fetchHandler = async (input, init) => {
      calls.push({ url: String(input), ...(init ? { init } : {}) });
      return new Response(JSON.stringify({ video_id: 'vid-1', task_id: 'task-1' }), { status: 200 });
    };
    const approved = await appOn.inject({ method: 'POST', url: modelApproveUrl(pendingId), headers });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({
      task_id: pendingId, status: 'submitted', vendor_video_id: 'vid-1', vendor_task_id: 'task-1',
      approved_by: staffId, polls: 0,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://video.example/v1/videos');
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({
      model: `agnes-video-${suffix}`, prompt: 'a red cube turning', mode: 'text',
      seconds: '4', size: '720P', aspect_ratio: '16:9', n: 1,
    });
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe('Bearer sk-video-secret');

    const repeat = await appOn.inject({ method: 'POST', url: modelApproveUrl(pendingId), headers });
    expect(repeat.statusCode).toBe(409);
    expect(repeat.json()).toEqual({ detail: `task ${pendingId} is submitted, expected pending_approval` });

    fetchHandler = async (input) => {
      calls.push({ url: String(input) });
      return new Response(JSON.stringify({ status: 'processing' }), { status: 200 });
    };
    const processing = await appOn.inject({ method: 'POST', url: modelSyncUrl(pendingId), headers });
    expect(processing.statusCode).toBe(200);
    expect(processing.json()).toMatchObject({ status: 'submitted', polls: 1, url: null, error: null });
    expect(calls[1]!.url).toContain('https://video.example/agnesapi?video_id=vid-1&model_name=');

    fetchHandler = async (input) => {
      calls.push({ url: String(input) });
      return new Response(JSON.stringify({ status: 'completed', url: 'https://cdn.example/v.mp4' }), { status: 200 });
    };
    const completed = await appOn.inject({ method: 'POST', url: modelSyncUrl(pendingId), headers });
    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({ status: 'completed', polls: 2, url: 'https://cdn.example/v.mp4' });
    const afterDone = await appOn.inject({ method: 'POST', url: modelSyncUrl(pendingId), headers });
    expect(afterDone.statusCode).toBe(409);
    expect(afterDone.json()).toEqual({ detail: `task ${pendingId} is completed, expected submitted` });

    const failedId = await insertTask('submitted', { vendor_video_id: 'vid-2', polls: 1, approved_at: true });
    fetchHandler = async () => new Response(JSON.stringify({ status: 'failed', error: 'queue full' }), { status: 200 });
    const failed = await appOn.inject({ method: 'POST', url: modelSyncUrl(failedId), headers });
    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toMatchObject({ status: 'failed', error: 'queue full', polls: 2 });
    const todo = await pool.query("SELECT todo_type, status, detail FROM ops_todos WHERE entity_id = $1", [failedId]);
    expect(todo.rows).toHaveLength(1);
    expect(todo.rows[0]).toMatchObject({ todo_type: 'video_generation_failed', status: 'open' });
    expect(todo.rows[0].detail).toMatchObject({ vendor_status: 'failed', reason: 'queue full' });

    const submitFailId = await insertTask('pending_approval');
    fetchHandler = async () => new Response('busy', { status: 503 });
    const submitFailed = await appOn.inject({ method: 'POST', url: modelApproveUrl(submitFailId), headers });
    expect(submitFailed.statusCode).toBe(200);
    expect(submitFailed.json()).toMatchObject({ status: 'failed', error: 'video submit rejected: 503: busy' });
    const failedAudit = await pool.query('SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY action', [submitFailId]);
    expect(failedAudit.rows.map((row) => row.action)).toEqual(['video_task.failed', 'video_task.todo_opened']);

    await pool.query(
      `INSERT INTO config_items (key, category, value, value_type, validation, source_ref, version)
       VALUES ('content.video_real_daily_seconds_cap', 'content', '0'::jsonb, 'int', '{"min":0}'::jsonb, 'test', 1)
       ON CONFLICT (key) DO UPDATE SET value = '0'::jsonb`,
    );
    const cappedId = await insertTask('pending_approval');
    const capped = await appOn.inject({ method: 'POST', url: modelApproveUrl(cappedId), headers });
    expect(capped.statusCode).toBe(409);
    expect(String(capped.json().detail)).toMatch(/^daily video seconds cap reached \(\d+\/0s\)$/);
  });
});
