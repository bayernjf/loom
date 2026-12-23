import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('FCW, A2A, intake and content read routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-t-${suffix}`;
  const otherTenant = `zz-other-${suffix}`;
  const intakeId = randomUUID();
  const productSpaceId = randomUUID();
  const pwsId = randomUUID();
  const pcpId = randomUUID();
  const slotId = randomUUID();
  const cspId = randomUUID();
  const cstpId = randomUUID();
  const cepId = randomUUID();
  const ccrId = randomUUID();
  const lawId = randomUUID();
  const finalId = randomUUID();
  const reviewFinalId = randomUUID();
  const taskId = randomUUID();
  const snapshotId = randomUUID();
  const contentReadyId = randomUUID();
  const contentReviewId = randomUUID();
  const segmentId = randomUUID();
  const objectId = randomUUID();
  const videoTaskId = randomUUID();
  const langCode = `zz${suffix}`;
  const countryCode = `Z${suffix.slice(0, 3)}`;
  const agentSecret = `loom_${randomBytes(24).toString('base64url')}`;
  const clientSecret = `loom_client_${randomBytes(24).toString('base64url')}`;
  const agentHeaders = { authorization: `Bearer ${agentSecret}` };
  const clientHeaders = { authorization: `Bearer ${clientSecret}` };
  const opsQuery = 'actor_id=ops-reader&roles=operations';
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false, publicBaseUrl: 'https://loom.example' });
    await app.ready();
    await pool.query(
      `INSERT INTO agent_api_keys (key_id, name, key_hash, key_prefix, status)
       VALUES ($1, 'zz-read-key', $2, $3, 'active')`,
      [randomUUID(), hashKey(agentSecret), agentSecret.slice(0, 12)],
    );
    await pool.query(
      `INSERT INTO client_access_tokens (token_id, tenant_id, client_name, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz-read-client', $3, $4, 'active')`,
      [randomUUID(), tenantId, hashKey(clientSecret), clientSecret.slice(0, 12)],
    );
    await pool.query(
      `INSERT INTO product_intake_applications
         (intake_id, tenant_id, status, profile, created_at)
       VALUES ($1, $2, 'in_review', $3::jsonb, '2026-12-22T10:00:00Z')`,
      [intakeId, tenantId, JSON.stringify({ product_name: 'ZZ Product' })],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, profile_snapshot, lifecycle, target_languages)
       VALUES ($1, $2, $3, '{}'::jsonb, 'modeling', $4::jsonb)`,
      [productSpaceId, tenantId, intakeId, JSON.stringify([langCode])],
    );
    await pool.query(
      `INSERT INTO pws_snapshots
         (pws_id, tenant_id, product_space_id, version, status, is_active,
          fingerprint, snapshot, readiness)
       VALUES ($1, $2, $3, 'v1.0', 'frozen', true, 'fp-zz', '{"atoms":[]}'::jsonb, '{"all_green":true}'::jsonb)`,
      [pwsId, tenantId, productSpaceId],
    );
    await pool.query(
      `INSERT INTO pcp_weight_tables
         (pcp_id, tenant_id, product_space_id, platform, weights, status)
       VALUES ($1, $2, $3, 'tiktok', '{"fit":1}'::jsonb, 'active')`,
      [pcpId, tenantId, productSpaceId],
    );
    await pool.query(
      `INSERT INTO publish_slots (slot_id, platform, code, name, slot_type)
       VALUES ($1, 'tiktok', 'zz-slot', 'ZZ Slot', 'feed')`,
      [slotId],
    );
    for (const [packageId, kind] of [
      [cspId, 'csp'],
      [cstpId, 'cstp'],
      [cepId, 'cep'],
    ] as const) {
      await pool.query(
        `INSERT INTO packages
           (package_id, kind, tenant_id, product_space_id, platform, goal, payload)
         VALUES ($1, $2, $3, $4, 'tiktok', 'sales', '{"summary":"ok"}'::jsonb)`,
        [packageId, kind, tenantId, productSpaceId],
      );
    }
    await pool.query(
      `INSERT INTO ccr_reports
         (ccr_id, tenant_id, product_space_id, pws_id, country, status,
          block_required, hits, wordlist_context, decided_by, decided_at, created_at)
       VALUES ($1, $2, $3, $4, $5, 'clean', false, '{}'::jsonb, '{}'::jsonb,
               'rev', '2026-12-22T11:05:00Z', '2026-12-22T11:00:00Z')`,
      [ccrId, tenantId, productSpaceId, pwsId, countryCode],
    );
    await pool.query(
      `INSERT INTO law_reviews
         (law_review_id, tenant_id, product_space_id, pws_id, domain, status,
          conclusion, decided_by, decided_at, created_at)
       VALUES ($1, $2, $3, $4, 'medical', 'approved', 'ok', 'rev',
               '2026-12-22T10:30:00Z', '2026-12-22T10:00:00Z')`,
      [lawId, tenantId, productSpaceId, pwsId],
    );
    await pool.query(
      `INSERT INTO final_content_whitelists
         (final_id, task_id, tenant_id, product_space_id, pws_id, pwc_id, pcp_id,
          csp_package_id, cstp_package_id, cep_package_id, ccr_report_id, law_review_id,
          platform, slot_id, goal, country, score, score_detail, score_incomplete,
          guards, guards_passed, publish_status, issued_by, created_at, published_at)
       VALUES ($1, $2, $3, $4, $5, 'zz-pwc', $6, $7, $8, $9, $10, $11,
               'tiktok', $12, 'sales', $13, 95, '{"fit":95}'::jsonb, false,
               '{"items":[]}'::jsonb, true, 'published', 'ops',
               '2026-12-22T12:00:00Z', '2026-12-22T12:30:00Z')`,
      [finalId, taskId, tenantId, productSpaceId, pwsId, pcpId, cspId, cstpId, cepId, ccrId, lawId, slotId, countryCode],
    );
    await pool.query(
      `INSERT INTO fcw_snapshots
         (snapshot_id, final_id, tenant_id, product_space_id, version, status,
          is_active, platform, slot_id, goal, country, snapshot, created_at)
       VALUES ($1, $2, $3, $4, 'v1.0', 'active', true, 'tiktok', $5, 'sales', $6,
               '{"ok":true}'::jsonb, '2026-12-22T12:01:00Z')`,
      [snapshotId, finalId, tenantId, productSpaceId, slotId, countryCode],
    );
    await pool.query(
      `INSERT INTO fcw_assembly_tasks
         (task_id, tenant_id, product_space_id, pws_id, platform, goal, country,
          requested_count, slot_ids, status, results, created_by)
       VALUES ($1, $2, $3, $4, 'tiktok', 'sales', $6, 1, $5::jsonb,
               'completed', '[]'::jsonb, 'ops')`,
      [taskId, tenantId, productSpaceId, pwsId, JSON.stringify([slotId]), countryCode],
    );
    await pool.query(
      `INSERT INTO content_languages (code, name, markets, status)
       VALUES ($1, 'ZZ Language', $2::jsonb, 'active')`,
      [langCode, JSON.stringify([countryCode])],
    );
    for (const [contentId, rowFinalId, status, score, body, createdAt] of [
      [contentReadyId, finalId, 'ready_for_publish', 0.9, 'ready body', '2026-12-22T13:00:00Z'],
      [contentReviewId, reviewFinalId, 'review', 0.7, 'review body', '2026-12-22T14:00:00Z'],
    ] as const) {
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform,
            country, language, body, review_hits, status, quality_score, created_at)
         VALUES ($1, $2, $3, $4, 'sales', 'tiktok', $10, $5, $6,
                 '[]'::jsonb, $7, $8, $9)`,
        [contentId, tenantId, productSpaceId, rowFinalId, langCode, body, status, score, createdAt, countryCode],
      );
    }
    await pool.query(
      `INSERT INTO video_segments
         (segment_id, content_id, seq, type, text, created_by)
       VALUES ($1, $2, 1, 'hook', 'hello', 'ops')`,
      [segmentId, contentReadyId],
    );
    await pool.query(
      `INSERT INTO video_objects
         (object_id, content_id, bucket, object_key, source, created_by)
       VALUES ($1, $2, 'zz-bucket', 'zz/key.mp4', 'generated', 'ops')`,
      [objectId, contentReadyId],
    );
    await pool.query(
      `INSERT INTO video_generation_tasks
         (task_id, content_id, final_id, tenant_id, provider, model_code, prompt, created_by)
       VALUES ($1, $2, $3, $4, 'seedance', 'seedance-1', 'a clip', 'ops')`,
      [videoTaskId, contentReadyId, finalId, tenantId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM video_generation_tasks WHERE task_id = $1', [videoTaskId]);
    await pool.query('DELETE FROM video_objects WHERE object_id = $1', [objectId]);
    await pool.query('DELETE FROM video_segments WHERE segment_id = $1', [segmentId]);
    await pool.query('DELETE FROM content_products WHERE content_id = ANY($1)', [[contentReadyId, contentReviewId]]);
    await pool.query('DELETE FROM content_languages WHERE code = $1', [langCode]);
    await pool.query('DELETE FROM fcw_assembly_tasks WHERE task_id = $1', [taskId]);
    await pool.query('DELETE FROM fcw_snapshots WHERE snapshot_id = $1', [snapshotId]);
    await pool.query('DELETE FROM final_content_whitelists WHERE final_id = $1', [finalId]);
    await pool.query('DELETE FROM law_reviews WHERE law_review_id = $1', [lawId]);
    await pool.query('DELETE FROM ccr_reports WHERE ccr_id = $1', [ccrId]);
    await pool.query('DELETE FROM packages WHERE package_id = ANY($1)', [[cspId, cstpId, cepId]]);
    await pool.query('DELETE FROM publish_slots WHERE slot_id = $1', [slotId]);
    await pool.query('DELETE FROM pcp_weight_tables WHERE pcp_id = $1', [pcpId]);
    await pool.query('DELETE FROM pws_snapshots WHERE pws_id = $1', [pwsId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM client_access_tokens WHERE key_prefix = $1', [clientSecret.slice(0, 12)]);
    await pool.query('DELETE FROM agent_api_keys WHERE key_prefix = $1', [agentSecret.slice(0, 12)]);
    await pool.end();
  });

  it('serves the A2A agent card on all three well-known paths', async () => {
    for (const path of ['/api/a2a/agent-card', '/.well-known/agent-card.json', '/.well-known/agent.json']) {
      const response = await app.inject({ method: 'GET', url: path });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('public, max-age=300');
      expect(response.json()).toMatchObject({
        name: 'loom',
        url: 'https://loom.example/api/a2a/tasks',
      });
    }
  });

  it('reads FCW lists, detail, material pack, assembly task and admin views', async () => {
    const tenantList = await app.inject({ method: 'GET', url: `/api/fcw?tenant_id=${tenantId}` });
    expect(tenantList.statusCode).toBe(200);
    expect(tenantList.json()).toEqual([expect.objectContaining({ final_id: finalId, tenant_id: tenantId })]);

    const detail = await app.inject({ method: 'GET', url: `/api/fcw/${finalId}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ final_id: finalId, country: countryCode, score: 95 });
    const missing = await app.inject({ method: 'GET', url: `/api/fcw/nope-${suffix}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: `FCW not found: nope-${suffix}` });

    const material = await app.inject({ method: 'GET', url: `/api/fcw/${finalId}/material.json` });
    expect(material.statusCode).toBe(200);
    expect(material.headers['content-disposition']).toBe(
      `attachment; filename="fcw-material-${finalId}.json"`,
    );
    expect(material.json()).toMatchObject({
      schema: 'loom.fcw.material-pack.v1',
      issued: { tenant_id: tenantId, country: countryCode, score: 95 },
    });

    const task = await app.inject({ method: 'GET', url: `/api/fcw/assembly-tasks/${taskId}` });
    expect(task.statusCode).toBe(200);
    expect(task.json()).toMatchObject({ task_id: taskId, requested_count: 1 });
    const missingTask = await app.inject({ method: 'GET', url: `/api/fcw/assembly-tasks/nope-${suffix}` });
    expect(missingTask.statusCode).toBe(404);

    const bySpace = await app.inject({ method: 'GET', url: `/api/product-spaces/${productSpaceId}/fcw` });
    expect(bySpace.statusCode).toBe(200);
    expect(bySpace.json()).toEqual([expect.objectContaining({ final_id: finalId })]);

    const admin = await app.inject({
      method: 'GET',
      url: `/api/admin/fcw?actor_id=ops&roles=operations&tenant_id=${tenantId}`,
    });
    expect(admin.statusCode).toBe(200);
    expect(admin.json()).toMatchObject({
      count: 1,
      total: 1,
      has_more: false,
      items: [expect.objectContaining({ final_id: finalId, snapshot_status: 'active' })],
    });
    const adminMaterial = await app.inject({
      method: 'GET',
      url: `/api/admin/fcw/${finalId}/material?${opsQuery}`,
    });
    expect(adminMaterial.statusCode).toBe(200);
    expect(adminMaterial.headers['content-disposition']).toBeUndefined();
    expect(adminMaterial.json()).toMatchObject({ schema: 'loom.fcw.material-pack.v1' });
  });

  it('reads intake lists, overview, detail, events, product space and ops queue', async () => {
    const unauth = await app.inject({ method: 'GET', url: `/api/intakes?tenant_id=${tenantId}` });
    expect(unauth.statusCode).toBe(401);

    const list = await app.inject({
      method: 'GET',
      url: `/api/intakes?tenant_id=${tenantId}`,
      headers: clientHeaders,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({
      total: 1,
      items: [expect.objectContaining({ intake_id: intakeId, status: 'in_review' })],
    });

    const overview = await app.inject({
      method: 'GET',
      url: `/api/intakes/overview?tenant_id=${tenantId}`,
      headers: clientHeaders,
    });
    expect(overview.json()).toEqual({ total: 1, by_status: { in_review: 1 } });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/intakes/${intakeId}`,
      headers: clientHeaders,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ intake_id: intakeId, category_pending_id: null });

    const wrongTenant = await app.inject({
      method: 'GET',
      url: `/api/intakes/${intakeId}?tenant_id=${otherTenant}`,
      headers: clientHeaders,
    });
    expect(wrongTenant.statusCode).toBe(401);

    const events = await app.inject({
      method: 'GET',
      url: `/api/intakes/${intakeId}/allowed-events`,
      headers: clientHeaders,
    });
    expect(events.json()).toEqual({
      status: 'in_review',
      allowed_events: ['review_need_info', 'review_approve', 'review_reject'],
    });

    const space = await app.inject({
      method: 'GET',
      url: `/api/intakes/${intakeId}/product-space`,
      headers: clientHeaders,
    });
    expect(space.statusCode).toBe(200);
    expect(space.json()).toMatchObject({
      product_space_id: productSpaceId,
      intake_id: intakeId,
      target_languages: [langCode],
    });

    const opsQueue = await app.inject({
      method: 'GET',
      url: `/api/intakes/ops-queue?${opsQuery}&status=in_review&limit=100`,
    });
    expect(opsQueue.statusCode).toBe(200);
    expect(opsQueue.json().items).toEqual(
      expect.arrayContaining([expect.objectContaining({ intake_id: intakeId, created_at: expect.any(String) })]),
    );
    const badStatus = await app.inject({
      method: 'GET',
      url: `/api/intakes/ops-queue?${opsQuery}&status=bogus`,
    });
    expect(badStatus.statusCode).toBe(422);
    expect(badStatus.json()).toEqual({ detail: 'unknown intake status: bogus' });
  });

  it('reads admin content queues, content detail, video assets and tenant content', async () => {
    const ready = await app.inject({
      method: 'GET',
      url: `/api/admin/content/ready-to-publish?${opsQuery}`,
    });
    expect(ready.statusCode).toBe(200);
    const readyRows = ready.json() as Array<Record<string, unknown>>;
    const readyRow = readyRows.find((row) => row.content_id === contentReadyId);
    expect(readyRow).toMatchObject({ status: 'ready_for_publish', quality_threshold: 0.85, quality_advisory: false });
    expect(readyRow).not.toHaveProperty('body');

    const needs = await app.inject({
      method: 'GET',
      url: `/api/admin/content/needs-attention?${opsQuery}`,
    });
    expect(needs.statusCode).toBe(200);
    expect(needs.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ content_id: contentReviewId, quality_advisory: true })]),
    );

    const adminDetail = await app.inject({
      method: 'GET',
      url: `/api/admin/content/${contentReadyId}?${opsQuery}`,
    });
    expect(adminDetail.statusCode).toBe(200);
    expect(adminDetail.json()).toMatchObject({ content_id: contentReadyId, body: 'ready body' });

    const segments = await app.inject({
      method: 'GET',
      url: `/api/admin/content/${contentReadyId}/video-segments?${opsQuery}`,
    });
    expect(segments.json()).toEqual([expect.objectContaining({ segment_id: segmentId, seq: 1 })]);

    const objects = await app.inject({
      method: 'GET',
      url: `/api/admin/content/${contentReadyId}/video-objects?${opsQuery}`,
    });
    expect(objects.json()).toEqual([expect.objectContaining({ object_id: objectId, bucket: 'zz-bucket' })]);

    const tasks = await app.inject({
      method: 'GET',
      url: `/api/admin/video-generation-tasks?${opsQuery}&content_id=${contentReadyId}`,
    });
    expect(tasks.json()).toEqual([expect.objectContaining({ task_id: videoTaskId })]);
    const taskDetail = await app.inject({
      method: 'GET',
      url: `/api/admin/video-generation-tasks/${videoTaskId}?${opsQuery}`,
    });
    expect(taskDetail.statusCode).toBe(200);
    const missingTask = await app.inject({
      method: 'GET',
      url: `/api/admin/video-generation-tasks/nope-${suffix}?${opsQuery}`,
    });
    expect(missingTask.statusCode).toBe(404);

    const eligible = await app.inject({
      method: 'GET',
      url: `/api/content/eligible-languages?${opsQuery}&final_id=${finalId}`,
    });
    expect(eligible.statusCode).toBe(200);
    expect(eligible.json()).toEqual({
      final_id: finalId,
      country: countryCode,
      ps_target_languages: [langCode],
      eligible: [langCode],
    });

    const languages = await app.inject({
      method: 'GET',
      url: '/api/content/languages',
      headers: clientHeaders,
    });
    expect(languages.statusCode).toBe(200);
    expect(languages.json()).toEqual(expect.arrayContaining([expect.objectContaining({ code: langCode })]));

    const contentList = await app.inject({
      method: 'GET',
      url: `/api/content?tenant_id=${tenantId}`,
      headers: clientHeaders,
    });
    expect(contentList.statusCode).toBe(200);
    const rows = contentList.json() as Array<Record<string, unknown>>;
    expect(rows.map((row) => row.content_id)).toEqual([contentReviewId, contentReadyId]);
    expect(rows[0]).not.toHaveProperty('body');

    const contentDetail = await app.inject({
      method: 'GET',
      url: `/api/content/${contentReadyId}?tenant_id=${tenantId}`,
      headers: clientHeaders,
    });
    expect(contentDetail.statusCode).toBe(200);
    expect(contentDetail.json()).toMatchObject({ content_id: contentReadyId, body: 'ready body' });

    const crossTenant = await app.inject({
      method: 'GET',
      url: `/api/content/${contentReadyId}?tenant_id=${otherTenant}`,
      headers: clientHeaders,
    });
    expect(crossTenant.statusCode).toBe(401);
  });
});