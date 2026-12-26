/**
 * T0-B2 local verification: controlled FCW issuance + content review chain.
 *
 * Requires a reachable PostgreSQL 16 admin DSN (default local OrbStack PG on 8701).
 * Creates an isolated temporary database, applies the baseline, seeds the minimal
 * upstream fixture (PWS frozen / packages / clean CCR), starts the real Fastify app
 * over HTTP, then drives:
 *   preview -> assemble(final_id) -> content generate(review) -> revise -> body edit -> approve
 * Plus fail-closed checks: unauth, duplicate issue, blocked guard, revoked final, cross-tenant.
 *
 * Usage:
 *   npm run verify:t0b2
 *   T0B2_ADMIN_DSN=postgresql://loom:loom@localhost:8701/postgres npm run verify:t0b2
 *   T0B2_PORT=3032 npm run verify:t0b2
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { buildApp } from '../src/app.js';
import { hashKey } from '../src/core/staff_auth.js';
import { ensureBaseline } from '../src/db/migrations.js';

const here = dirname(fileURLToPath(import.meta.url));
const adminDsn = process.env.T0B2_ADMIN_DSN
  ?? process.env.LOOM_TEST_ADMIN_DSN
  ?? 'postgresql://loom:loom@localhost:8701/postgres';
const port = Number(process.env.T0B2_PORT ?? '3032');
const keepDb = process.env.T0B2_KEEP_DB === '1';

type Json = Record<string, unknown>;

interface HttpResult {
  status: number;
  body: Json | string;
}

function asJson(value: Json | string): Json {
  if (typeof value === 'string') throw new Error(`expected JSON, got text: ${value.slice(0, 200)}`);
  return value;
}

async function main(): Promise<void> {
  const admin = new Pool({ connectionString: adminDsn });
  const suffix = randomBytes(4).toString('hex');
  const dbName = `loom_t0b2_${Date.now()}_${suffix}`;
  const targetUrl = new URL(adminDsn.replace(/^postgresql\+asyncpg:/, 'postgresql:'));
  targetUrl.pathname = `/${dbName}`;
  const pool = new Pool({ connectionString: targetUrl.toString() });
  let app: ReturnType<typeof buildApp> | undefined;
  let created = false;

  try {
    await admin.query(`CREATE DATABASE ${dbName}`);
    created = true;

    const schemaSql = await readFile(resolve(here, '../migrations/baseline/schema.sql'), 'utf8');
    const seedSql = await readFile(resolve(here, '../migrations/baseline/seed.sql'), 'utf8');
    const baseline = await ensureBaseline(pool, { schemaSql, seedSql });

    const tenantId = `zz-t0b2-${suffix}`;
    const goal = `fg${suffix}`.slice(0, 12);
    const intakeId = randomUUID();
    const productSpaceId = randomUUID();
    const pwsId = randomUUID();
    const pwcId = randomUUID();
    const pcpId = randomUUID();
    const cspId = randomUUID();
    const cstpId = randomUUID();
    const cepId = randomUUID();
    const ccrId = randomUUID();
    const slot1 = randomUUID();
    const slot2 = randomUUID();
    const opsKeyId = randomUUID();
    const clientTokenId = randomUUID();
    const staffId = `zz-t0b2-staff-${suffix}`;
    const staffToken = `loom_staff_${randomBytes(24).toString('base64url')}`;
    const clientToken = `loom_client_${randomBytes(24).toString('base64url')}`;
    const staffHeaders = { authorization: `Bearer ${staffToken}` };
    const clientHeaders = { authorization: `Bearer ${clientToken}` };
    const actor = { id: `t0b2-${suffix}`, roles: ['operations'] };

    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 't0b2 verifier', '["operations","platform_admin"]'::jsonb, $3, $4, 'active')`,
      [opsKeyId, staffId, hashKey(staffToken), staffToken.slice(0, 12)],
    );
    await pool.query(
      `INSERT INTO client_access_tokens (token_id, tenant_id, client_name, key_hash, key_prefix, status)
       VALUES ($1, $2, 't0b2 client', $3, $4, 'active')`,
      [clientTokenId, tenantId, hashKey(clientToken), clientToken.slice(0, 12)],
    );
    await pool.query('INSERT INTO content_goals (code, status) VALUES ($1, \'active\')', [goal]);
    await pool.query(
      `INSERT INTO goal_fit_weights (goal, weights)
       VALUES ($1, '{"traffic":0.25,"safe":0.25,"conv":0.25,"load":0.25}'::jsonb)`,
      [goal],
    );
    const lang = await pool.query<{ code: string }>("SELECT code FROM content_languages WHERE code = 'zh-CN'");
    if (!lang.rows[0]) {
      await pool.query(
        "INSERT INTO content_languages (code, name, markets, status) VALUES ('zh-CN', '简体中文', '[]'::jsonb, 'active')",
      );
    }
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'in_review', '{"product_name":"T0-B2 Verify"}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, profile_snapshot, lifecycle)
       VALUES ($1, $2, $3, '{}'::jsonb, 'modeling')`,
      [productSpaceId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO pws_snapshots
         (pws_id, tenant_id, product_space_id, version, status, is_active, fingerprint, snapshot, readiness)
       VALUES ($1, $2, $3, 'v1', 'frozen', true, 'fp-t0b2', '{}'::jsonb, '{}'::jsonb)`,
      [pwsId, tenantId, productSpaceId],
    );
    await pool.query(
      `INSERT INTO pws_snapshot_items (item_id, pws_id, kind, ref_id, seq, payload)
       VALUES ($1, $2, 'pwc', $3, 0, $4::jsonb)`,
      [randomUUID(), pwsId, pwcId, JSON.stringify({ goals: [goal], score: 0.8 })],
    );
    await pool.query(
      `INSERT INTO pcp_weight_tables (pcp_id, tenant_id, product_space_id, platform, weights, status)
       VALUES ($1, $2, $3, 'tiktok', '{"fit":1}'::jsonb, 'active')`,
      [pcpId, tenantId, productSpaceId],
    );
    for (const [slotId, code] of [[slot1, `t0slot1-${suffix}`], [slot2, `t0slot2-${suffix}`]] as const) {
      await pool.query(
        `INSERT INTO publish_slots (slot_id, platform, code, name, slot_type, traffic, safe, conv, load)
         VALUES ($1, 'tiktok', $2, 'T0-B2 Slot', 'feed', 80, 60, 40, 20)`,
        [slotId, code],
      );
    }
    for (const [packageId, kind, conf] of [[cspId, 'csp', 0.9], [cstpId, 'cstp', 0.7], [cepId, 'cep', 0.8]] as const) {
      await pool.query(
        `INSERT INTO packages (package_id, kind, tenant_id, product_space_id, platform, goal, payload, conf, gate, status)
         VALUES ($1, $2, $3, $4, 'tiktok', $5, '{"summary":"ok"}'::jsonb, $6, 'approved', 'active')`,
        [packageId, kind, tenantId, productSpaceId, goal, conf],
      );
    }
    await pool.query(
      `INSERT INTO ccr_reports
         (ccr_id, tenant_id, product_space_id, pws_id, country, status, block_required, hits, wordlist_context)
       VALUES ($1, $2, $3, $4, NULL, 'clean', false, '{}'::jsonb, '{}'::jsonb)`,
      [ccrId, tenantId, productSpaceId, pwsId],
    );
    const revokedFinalId = `zz-t0b2-revoked-${suffix}`;
    const revokedPsId = randomUUID();
    await pool.query(
      `INSERT INTO final_content_whitelists
         (final_id, tenant_id, product_space_id, pws_id, pwc_id, pcp_id,
          csp_package_id, cstp_package_id, cep_package_id, platform, slot_id,
          goal, country, score_detail, guards, guards_passed, publish_status, issued_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'tiktok', $10,
               $11, 'US', '{}'::jsonb, '{}'::jsonb, true, 'published', 'tester', now())`,
      [
        revokedFinalId, tenantId, revokedPsId, randomUUID(), randomUUID(), randomUUID(),
        randomUUID(), randomUUID(), randomUUID(), randomUUID(), goal,
      ],
    );
    await pool.query(
      `INSERT INTO fcw_snapshots
         (snapshot_id, final_id, tenant_id, product_space_id, version, status, is_active,
          platform, slot_id, goal, country, snapshot)
       VALUES ($1, $2, $3, $4, 'v1', 'revoked', false, 'tiktok', $5, $6, 'US', '{}'::jsonb)`,
      [randomUUID(), revokedFinalId, tenantId, revokedPsId, randomUUID(), goal],
    );

    app = buildApp({ pool, staffAuthEnabled: false });
    await app.listen({ host: '127.0.0.1', port });
    const base = `http://127.0.0.1:${port}`;

    async function http(
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ): Promise<HttpResult> {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let parsed: Json | string = text;
      try {
        parsed = text ? JSON.parse(text) as Json : {};
      } catch {
        parsed = text;
      }
      return { status: res.status, body: parsed };
    }

    const checks: Record<string, unknown> = {};
    const health = await http('GET', '/healthz');
    if (health.status !== 200) throw new Error(`healthz -> ${health.status}`);
    const metrics = await http('GET', '/metrics');
    if (metrics.status !== 200 || typeof metrics.body !== 'string') {
      throw new Error(`metrics -> ${metrics.status}`);
    }
    const hub = await http('GET', '/api/admin/ai-models/hub-status?actor_id=t0b2&roles=platform_admin');
    if (hub.status !== 200) throw new Error(`hub-status -> ${hub.status}`);
    checks.health = health.body;
    checks.metrics_content_type = 'text/plain';
    checks.hub_status = hub.body;

    const basePayload = { product_space_id: productSpaceId, platform: 'tiktok', slot_id: slot1, goal, actor };
    const unauth = await http('POST', '/api/fcw/assemble/preview', basePayload);
    if (unauth.status !== 401) throw new Error(`unauth preview -> ${unauth.status}`);
    checks.unauth_preview_status = unauth.status;

    const preview = await http('POST', '/api/fcw/assemble/preview', basePayload, staffHeaders);
    if (preview.status !== 200) throw new Error(`preview -> ${preview.status}: ${JSON.stringify(preview.body)}`);
    const previewJson = asJson(preview.body);
    if (previewJson.guards_passed !== true) throw new Error(`preview guards_passed != true: ${JSON.stringify(previewJson)}`);
    checks.preview_guards_passed = previewJson.guards_passed;
    checks.preview_guard_codes = Array.isArray(previewJson.guards)
      ? previewJson.guards.map((g) => (g as { code?: string }).code)
      : [];

    const assembled = await http('POST', '/api/fcw/assemble', basePayload, staffHeaders);
    if (assembled.status !== 200) throw new Error(`assemble -> ${assembled.status}: ${JSON.stringify(assembled.body)}`);
    const fcw = asJson(assembled.body);
    const finalId = typeof fcw.final_id === 'string' ? fcw.final_id : '';
    if (!finalId) throw new Error(`assemble returned no final_id: ${JSON.stringify(fcw)}`);
    checks.final_id = finalId;
    checks.fcw_status = fcw.publish_status;
    checks.fcw_score = fcw.score;

    const duplicate = await http('POST', '/api/fcw/assemble', basePayload, staffHeaders);
    if (duplicate.status !== 409) throw new Error(`duplicate assemble -> ${duplicate.status}`);
    checks.duplicate_assemble_status = duplicate.status;

    const generated = await http('POST', '/api/content/generate', { final_id: finalId, actor }, staffHeaders);
    if (generated.status !== 201) {
      throw new Error(`content generate -> ${generated.status}: ${JSON.stringify(generated.body)}`);
    }
    const content = asJson(generated.body);
    const contentId = typeof content.content_id === 'string' ? content.content_id : '';
    if (!contentId) throw new Error(`generate returned no content_id: ${JSON.stringify(content)}`);
    checks.content_id = contentId;
    checks.content_status = content.status;
    checks.content_quality_score = content.quality_score;

    const unauthGet = await http('GET', `/api/content/${contentId}?tenant_id=${tenantId}`);
    if (unauthGet.status !== 401) throw new Error(`unauth content get -> ${unauthGet.status}`);
    checks.unauth_content_get_status = unauthGet.status;

    const wrongTenant = await http('GET', `/api/content/${contentId}?tenant_id=other-${tenantId}`, undefined, clientHeaders);
    if (wrongTenant.status < 400) throw new Error(`cross-tenant content get -> ${wrongTenant.status}`);
    checks.cross_tenant_content_get_status = wrongTenant.status;

    const readBack = await http('GET', `/api/content/${contentId}?tenant_id=${tenantId}`, undefined, clientHeaders);
    if (readBack.status !== 200) throw new Error(`client read content -> ${readBack.status}: ${JSON.stringify(readBack.body)}`);
    checks.client_read_status = readBack.status;

    const revised = await http(
      'POST', `/api/content/${contentId}/revise?tenant_id=${tenantId}`,
      { actor: { id: 't0b2-client', roles: [] } }, clientHeaders,
    );
    if (revised.status !== 200) throw new Error(`revise -> ${revised.status}: ${JSON.stringify(revised.body)}`);
    checks.revise_status = asJson(revised.body).status;

    const editedBody = `T0-B2 人工改稿后的正文 ${suffix}`;
    const edited = await http(
      'PATCH', `/api/content/${contentId}/body?tenant_id=${tenantId}`,
      { body: editedBody, actor: { id: 't0b2-client', roles: [] } }, clientHeaders,
    );
    if (edited.status !== 200) throw new Error(`body edit -> ${edited.status}: ${JSON.stringify(edited.body)}`);
    const editedJson = asJson(edited.body);
    if (editedJson.body !== editedBody) throw new Error('body edit did not persist');
    checks.body_edit_status = editedJson.status;

    const approved = await http(
      'POST', `/api/content/${contentId}/approve?tenant_id=${tenantId}`,
      { actor: { id: 't0b2-client', roles: [] } }, clientHeaders,
    );
    if (approved.status !== 200) throw new Error(`approve -> ${approved.status}: ${JSON.stringify(approved.body)}`);
    checks.approve_status = asJson(approved.body).status;

    const revoked = await http('POST', '/api/content/generate', { final_id: revokedFinalId, actor }, staffHeaders);
    if (revoked.status !== 409) throw new Error(`revoked final generate -> ${revoked.status}`);
    checks.revoked_final_generate_status = revoked.status;

    await pool.query('UPDATE ccr_reports SET status = $2, block_required = true WHERE ccr_id = $1', [ccrId, 'blocked']);
    const beforeBlocked = await pool.query<{ count: string }>(
      'SELECT count(*) FROM final_content_whitelists WHERE tenant_id = $1', [tenantId],
    );
    const blockedPayload = { ...basePayload, slot_id: slot2 };
    const blockedPreview = await http('POST', '/api/fcw/assemble/preview', blockedPayload, staffHeaders);
    const blockedPreviewJson = blockedPreview.status === 200 ? asJson(blockedPreview.body) : {};
    if (blockedPreviewJson.guards_passed !== false) {
      throw new Error(`blocked preview did not fail guard: ${blockedPreview.status} ${JSON.stringify(blockedPreview.body)}`);
    }
    const blocked = await http('POST', '/api/fcw/assemble', blockedPayload, staffHeaders);
    if (blocked.status !== 409) throw new Error(`blocked assemble -> ${blocked.status}: ${JSON.stringify(blocked.body)}`);
    const afterBlocked = await pool.query<{ count: string }>(
      'SELECT count(*) FROM final_content_whitelists WHERE tenant_id = $1', [tenantId],
    );
    if (beforeBlocked.rows[0]?.count !== afterBlocked.rows[0]?.count) {
      throw new Error('blocked assemble created a final_id');
    }
    checks.blocked_preview_guards_passed = blockedPreviewJson.guards_passed;
    checks.blocked_assemble_status = blocked.status;
    checks.final_count_unchanged = true;

    const audits = await pool.query<{ action: string; count: string }>(
      'SELECT action, count(*)::text AS count FROM audit_logs WHERE tenant_id = $1 GROUP BY action ORDER BY action',
      [tenantId],
    );
    checks.audit_counts = Object.fromEntries(audits.rows.map((row) => [row.action, Number(row.count)]));
    if (!checks.audit_counts || !('fcw.issued' in (checks.audit_counts as Json))) {
      throw new Error(`missing fcw.issued audit: ${JSON.stringify(checks.audit_counts)}`);
    }

    const summary = {
      ok: true,
      task: 'T0-B2',
      baseline,
      port,
      checks,
    };
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    if (app) await app.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    if (created && !keepDb) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch((error) => {
        console.error(`cleanup: failed to drop ${dbName}:`, error instanceof Error ? error.message : error);
      });
    }
    await admin.end().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(`T0-B2 verification failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});