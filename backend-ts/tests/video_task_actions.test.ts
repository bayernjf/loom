import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('video generation task reject and attach routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-vt-${suffix}`;
  const keyId = randomUUID();
  const staffId = `zz-vt-staff-${suffix}`;
  const token = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${token}` };
  const contentRejectId = randomUUID();
  const contentAttachId = randomUUID();
  const contentPendingId = randomUUID();
  const taskPendingReject = randomUUID();
  const taskCompleted = randomUUID();
  const taskPendingAttach = randomUUID();
  const url = 'https://cdn.example.com/video/final.mp4';
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz video ops', '["operations"]'::jsonb, $3, $4, 'active')`,
      [keyId, staffId, hashKey(token), token.slice(0, 12)],
    );
    for (const contentId of [contentRejectId, contentAttachId, contentPendingId]) {
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform, language, body, review_hits, status)
         VALUES ($1, $2, $3, $4, 'sales', 'tiktok', 'en', 'placeholder-video-ref', '[]'::jsonb, 'review')`,
        [contentId, tenantId, randomUUID(), randomUUID()],
      );
    }
    for (const [taskId, contentId, status, taskUrl] of [
      [taskPendingReject, contentRejectId, 'pending_approval', null],
      [taskCompleted, contentAttachId, 'completed', url],
      [taskPendingAttach, contentPendingId, 'pending_approval', null],
    ] as const) {
      await pool.query(
        `INSERT INTO video_generation_tasks
           (task_id, content_id, final_id, tenant_id, provider, model_code, prompt, status, url)
         VALUES ($1, $2, $3, $4, 'seedance', 'seedance-2.5', 'make a video', $5, $6)`,
        [taskId, contentId, randomUUID(), tenantId, status, taskUrl],
      );
    }
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM video_generation_tasks WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM content_products WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  it('rejects pending tasks and attaches completed video url idempotently', async () => {
    const unauth = await app.inject({
      method: 'POST', url: `/api/admin/video-generation-tasks/${taskPendingReject}/reject`,
      payload: { reason: 'no' },
    });
    expect(unauth.statusCode).toBe(401);

    const missing = await app.inject({
      method: 'POST', url: `/api/admin/video-generation-tasks/${randomUUID()}/reject`, headers,
      payload: { reason: 'no' },
    });
    expect(missing.statusCode).toBe(404);

    const blank = await app.inject({
      method: 'POST', url: `/api/admin/video-generation-tasks/${taskPendingReject}/reject`, headers,
      payload: { reason: '   ' },
    });
    expect(blank.statusCode).toBe(422);
    expect(blank.json()).toEqual({ detail: 'reason is required' });

    const rejected = await app.inject({
      method: 'POST', url: `/api/admin/video-generation-tasks/${taskPendingReject}/reject`, headers,
      payload: { reason: '  quality not acceptable  ' },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json()).toMatchObject({
      task_id: taskPendingReject, status: 'rejected', error: 'quality not acceptable',
    });
    expect(rejected.json().finished_at).toBeTruthy();

    const again = await app.inject({
      method: 'POST', url: `/api/admin/video-generation-tasks/${taskPendingReject}/reject`, headers,
      payload: { reason: 'again' },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ detail: `task ${taskPendingReject} is rejected, expected pending_approval` });

    const pendingAttach = await app.inject({
      method: 'POST', url: `/api/admin/video-generation-tasks/${taskPendingAttach}/attach-to-content`, headers,
    });
    expect(pendingAttach.statusCode).toBe(409);
    expect(pendingAttach.json()).toEqual({
      detail: 'only a completed task with a url can be attached to content, current status=pending_approval',
    });

    const attached = await app.inject({
      method: 'POST', url: `/api/admin/video-generation-tasks/${taskCompleted}/attach-to-content`, headers,
    });
    expect(attached.statusCode).toBe(200);
    expect(attached.json()).toMatchObject({ task_id: taskCompleted, status: 'completed', url });
    const bodyAfter = await pool.query('SELECT body FROM content_products WHERE content_id = $1', [contentAttachId]);
    expect(bodyAfter.rows[0].body).toBe(url);

    const attachAgain = await app.inject({
      method: 'POST', url: `/api/admin/video-generation-tasks/${taskCompleted}/attach-to-content`, headers,
    });
    expect(attachAgain.statusCode).toBe(200);

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      'SELECT action, detail FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at, id',
      [tenantId],
    );
    expect(audits.rows.map((row) => row.action)).toEqual(['video_task.reject', 'video_task.attached_to_content']);
    expect(audits.rows[0]).toMatchObject({ detail: { content_id: contentRejectId, reason: 'quality not acceptable' } });
    expect(audits.rows[1]).toMatchObject({
      detail: { content_id: contentAttachId, before_body: 'placeholder-video-ref', url },
    });
  });
});
