import { randomBytes, randomUUID } from 'node:crypto';

import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { issueClientKey } from '../src/core/client_auth.js';
import { PLATFORM_ADMIN } from '../src/core/rbac.js';
import { hashKey } from '../src/core/staff_auth.js';

const HEADER =
  'platform_post_id,captured_at,plays,likes,comments,shares,inquiries,conversions,read_rate';

describe('effects callback, customer backfill, uploads and import jobs', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-eff-${suffix}`;
  const otherTenantId = `zz-eff-other-${suffix}`;
  const contentId = randomUUID();
  const discardedId = randomUUID();
  const otherContentId = randomUUID();
  const agentKeyId = randomUUID();
  const agentSecret = `loom_${randomBytes(24).toString('base64url')}`;
  const staffKeyId = randomUUID();
  const staffId = `zz-eff-staff-${suffix}`;
  const staffSecret = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const clientTokenIds: string[] = [];
  const jobIds: string[] = [];
  const externals = new Set<string>();
  let clientSecret = '';
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO agent_api_keys (key_id, name, key_hash, key_prefix, status)
       VALUES ($1, 'effects-agent', $2, $3, 'active')`,
      [agentKeyId, hashKey(agentSecret), agentSecret.slice(0, 12)],
    );
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, created_by)
       VALUES ($1, $2, 'ZZ Effects Ops', '["operations"]'::jsonb, $3, $4, 'test')`,
      [staffKeyId, staffId, hashKey(staffSecret), staffSecret.slice(0, 12)],
    );
    for (const [id, tenant, status, finalSuffix] of [
      [contentId, tenantId, 'ready_for_publish', 'a'],
      [discardedId, tenantId, 'discarded', 'b'],
      [otherContentId, otherTenantId, 'ready_for_publish', 'c'],
    ] as const) {
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform, review_hits, status)
         VALUES ($1, $2, $3, $4, 'TRUST', 'tiktok', '{}'::jsonb, $5)`,
        [id, tenant, `ps-${suffix}`, `final-eff-${suffix}-${finalSuffix}`, status],
      );
    }
    const issued = await issueClientKey(
      pool,
      { tenantId, clientName: `zz-eff-client-${suffix}` },
      { id: 'issuer', roles: [PLATFORM_ADMIN] },
      'staff_token',
    );
    clientSecret = issued.secret;
    clientTokenIds.push(issued.row.token_id);
  });

  afterAll(async () => {
    await app?.close();
    const contentIds = [contentId, discardedId, otherContentId];
    const externalList = [...externals, ...contentIds];
    await pool.query(
      'DELETE FROM effect_records WHERE external_content_id = ANY($1) OR matched_content_id = ANY($2)',
      [externalList, contentIds],
    );
    await pool.query('DELETE FROM effect_claims WHERE external_content_id = ANY($1)', [externalList]);
    if (jobIds.length) {
      await pool.query('DELETE FROM import_jobs WHERE job_id = ANY($1)', [jobIds]);
    }
    await pool.query('DELETE FROM content_products WHERE content_id = ANY($1)', [
      [contentId, discardedId, otherContentId],
    ]);
    await pool.query('DELETE FROM agent_api_keys WHERE key_id = $1', [agentKeyId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [staffKeyId]);
    if (clientTokenIds.length) {
      await pool.query('DELETE FROM client_access_tokens WHERE token_id = ANY($1)', [clientTokenIds]);
    }
    await pool.query(
      `DELETE FROM audit_logs
        WHERE tenant_id = ANY($1)
           OR entity_id = ANY($2)
           OR (action = 'effect.batch_received' AND actor_id = $3)
           OR (action = 'client_access_token.issue' AND entity_id = ANY($4))`,
      [
        [tenantId, otherTenantId],
        [agentKeyId, staffKeyId, ...clientTokenIds, ...jobIds],
        agentKeyId,
        clientTokenIds,
      ],
    );
    await pool.end();
  });

  it('requires an agent key for effect callbacks and ingests matched/orphan rows sparsely', async () => {
    const missing = await app.inject({
      method: 'POST',
      url: '/api/effect-callback',
      payload: { source: 'agent', records: [] },
    });
    expect(missing.statusCode).toBe(401);

    externals.add(contentId);
    externals.add('zz-ghost');
    externals.add(discardedId);
    const response = await app.inject({
      method: 'POST',
      url: '/api/effect-callback',
      headers: { authorization: `Bearer ${agentSecret}` },
      payload: {
        source: 'agent-1',
        records: [
          {
            content_id: contentId,
            platform_post_id: 'https://x/1',
            captured_at: '2026-09-01T10:00:00Z',
            metrics: { plays: 10, likes: 2, read_rate: 0.5, comments: null },
          },
          { content_id: 'zz-ghost', platform_post_id: 'p2', captured_at: '2026-09-02T10:00:00Z' },
          { content_id: discardedId, platform_post_id: 'p3', captured_at: '2026-09-01T10:00:00Z' },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ received: 3, matched: 1, orphan: 2, upserted: 0 });

    const row = await pool.query<{ status: string; metrics: Record<string, unknown>; received_by: string }>(
      `SELECT status, metrics, received_by FROM effect_records
        WHERE external_content_id = $1 AND captured_at = $2`,
      [contentId, '2026-09-01T10:00:00Z'],
    );
    expect(row.rows[0]).toMatchObject({
      status: 'matched',
      received_by: agentKeyId,
      metrics: { plays: 10, likes: 2, read_rate: 0.5 },
    });
    expect(row.rows[0]?.metrics).not.toHaveProperty('comments');

    const overwrite = await app.inject({
      method: 'POST',
      url: '/api/effect-callback',
      headers: { authorization: `Bearer ${agentSecret}` },
      payload: {
        source: 'agent-1',
        records: [
          {
            content_id: contentId,
            platform_post_id: 'https://x/1b',
            captured_at: '2026-09-01T10:00:00Z',
            metrics: { plays: 99 },
          },
        ],
      },
    });
    expect(overwrite.json()).toEqual({ received: 1, matched: 1, orphan: 0, upserted: 1 });

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/effect-callback',
      headers: { authorization: `Bearer ${agentSecret}` },
      payload: {
        source: 'agent-1',
        records: [
          { content_id: contentId, platform_post_id: 'p', captured_at: '2026-09-03T10:00:00Z' },
          {
            content_id: contentId,
            platform_post_id: 'p',
            captured_at: '2026-09-04T10:00:00Z',
            metrics: { plays: -1 },
          },
        ],
      },
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json()).toEqual({
      detail: {
        index: 1,
        field: 'metrics.plays',
        message: 'counter must be a non-negative integer',
      },
    });

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/effect-callback',
      headers: { authorization: `Bearer ${agentSecret}` },
      payload: {
        source: 'agent-1',
        records: [
          { content_id: contentId, platform_post_id: 'p', captured_at: '2026-09-05T10:00:00Z' },
          { content_id: contentId, platform_post_id: 'p', captured_at: '2026-09-05T10:00:00Z' },
        ],
      },
    });
    expect(duplicate.statusCode).toBe(422);

    const naive = await app.inject({
      method: 'POST',
      url: '/api/effect-callback',
      headers: { authorization: `Bearer ${agentSecret}` },
      payload: {
        source: 'agent-1',
        records: [
          { content_id: contentId, platform_post_id: 'p', captured_at: '2026-09-05T10:00:00' },
        ],
      },
    });
    expect(naive.statusCode).toBe(422);
    expect((naive.json() as { detail: { field: string } }).detail.field).toBe('captured_at');

    const audits = await pool.query<{ actor_id: string; detail: Record<string, unknown> }>(
      `SELECT actor_id, detail FROM audit_logs
        WHERE action = 'effect.batch_received' AND actor_id = $1`,
      [agentKeyId],
    );
    expect(audits.rows.length).toBeGreaterThanOrEqual(2);
    expect(audits.rows[0]?.detail).toMatchObject({
      source: 'agent-1',
      matched: 1,
      orphan: 2,
      _actor_via: 'agent_key',
    });
  });

  it('matches via claim fallback and enforces customer token tenant binding', async () => {
    const claimExternal = `zz-claim-${suffix}`;
    externals.add(claimExternal);
    await pool.query(
      `INSERT INTO effect_claims (external_content_id, content_id, claimed_by, claimed_at)
       VALUES ($1, $2, 'ops', now())`,
      [claimExternal, contentId],
    );
    const callback = await app.inject({
      method: 'POST',
      url: '/api/effect-callback',
      headers: { authorization: `Bearer ${agentSecret}` },
      payload: {
        source: 'agent-1',
        records: [
          { content_id: claimExternal, platform_post_id: 'p', captured_at: '2026-09-06T10:00:00Z' },
        ],
      },
    });
    expect(callback.statusCode).toBe(200);
    expect(callback.json()).toMatchObject({ matched: 1, orphan: 0 });

    const clientHeaders = { authorization: `Bearer ${clientSecret}` };
    const wrongTenant = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill',
      headers: clientHeaders,
      payload: {
        tenant_id: otherTenantId,
        records: [
          { content_id: otherContentId, platform_post_id: 'p', captured_at: '2026-09-01T10:00:00Z' },
        ],
        actor: { id: 'cust', roles: [] },
      },
    });
    expect(wrongTenant.statusCode).toBe(401);

    const ok = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill',
      headers: clientHeaders,
      payload: {
        tenant_id: tenantId,
        records: [
          {
            content_id: contentId,
            platform_post_id: 'p',
            captured_at: '2026-09-07T10:00:00Z',
            metrics: { plays: 5 },
          },
        ],
        actor: { id: 'cust', roles: [] },
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ received: 1, matched: 1, orphan: 0, upserted: 0 });

    const discarded = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill',
      headers: clientHeaders,
      payload: {
        tenant_id: tenantId,
        records: [
          { content_id: discardedId, platform_post_id: 'p', captured_at: '2026-09-07T10:00:00Z' },
        ],
        actor: { id: 'cust', roles: [] },
      },
    });
    expect(discarded.statusCode).toBe(422);
    expect((discarded.json() as { detail: Record<string, unknown> }).detail).toMatchObject({
      index: 0,
      field: 'content_id',
    });

    const staffOk = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill',
      headers: { authorization: `Bearer ${staffSecret}` },
      payload: {
        tenant_id: otherTenantId,
        records: [
          { content_id: otherContentId, platform_post_id: 'p', captured_at: '2026-09-01T10:00:00Z' },
        ],
        actor: { id: 'claimed-victim', roles: ['platform_admin'] },
      },
    });
    expect(staffOk.statusCode).toBe(200);
    const audit = await pool.query<{
      tenant_id: string;
      actor_id: string;
      actor_roles: string[];
      detail: Record<string, unknown>;
    }>(
      `SELECT tenant_id, actor_id, actor_roles, detail FROM audit_logs
        WHERE action = 'effect.customer_backfilled' AND tenant_id = $1`,
      [otherTenantId],
    );
    expect(audit.rows[0]).toMatchObject({
      tenant_id: otherTenantId,
      actor_id: staffId,
      actor_roles: ['operations'],
    });
    expect(audit.rows[0]?.detail).toMatchObject({
      _actor_via: 'staff_token',
      declared_actor: { id: 'claimed-victim', roles: ['platform_admin'] },
    });
  });

  it('uploads CSV backfill with validation receipts and idempotency', async () => {
    externals.add(contentId);
    const csv =
      '\ufeff' +
      HEADER +
      '\n' +
      '"https://x/1",2026-09-10T10:00:00Z,10,,,,,,0.4\n' +
      '\n' +
      'https://x/2,2026-09-11T18:30:00+08:00,25,3,1,,,,\n';
    const headers = { authorization: `Bearer ${clientSecret}` };
    const uploaded = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill/upload',
      headers,
      payload: { tenant_id: tenantId, content_id: contentId, csv, filename: 'batch.csv', actor: { id: 'cust', roles: [] } },
    });
    expect(uploaded.statusCode).toBe(200);
    const body = uploaded.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      received: 2,
      matched: 2,
      orphan: 0,
      upserted: 0,
      filename: 'batch.csv',
    });
    expect((body.rows as Array<{ line: number }>).map((row) => row.line)).toEqual([2, 4]);

    const again = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill/upload',
      headers,
      payload: { tenant_id: tenantId, content_id: contentId, csv: csv.split('\n')[1] ? `${HEADER}\nhttps://x/1,2026-09-10T10:00:00Z,10,,,,,,0.4\n` : '', actor: { id: 'cust', roles: [] } },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ upserted: 1 });

    const badCsv = `${HEADER}\n,2026-09-10T10:00:00,abc,,,,,,2\n`;
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill/upload',
      headers,
      payload: { tenant_id: tenantId, content_id: contentId, csv: badCsv, actor: { id: 'cust', roles: [] } },
    });
    expect(invalid.statusCode).toBe(422);
    const detail = (invalid.json() as { detail: { message: string; errors: Array<Record<string, unknown>> } }).detail;
    expect(detail.message).toBe('CSV validation failed');
    expect(detail.errors.map((e) => e.field)).toEqual(
      expect.arrayContaining(['platform_post_id', 'captured_at', 'metrics.plays', 'metrics.read_rate']),
    );
  });

  it('uploads Excel backfill and rejects invalid base64 and workbooks', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Backfill');
    sheet.addRow(HEADER.split(','));
    sheet.addRow(['excel-post-1', '2026-09-12T10:00:00Z', 30, 4, '', '', '', '', 0.25]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const headers = { authorization: `Bearer ${clientSecret}` };
    externals.add(contentId);
    const ok = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill/upload-excel',
      headers,
      payload: {
        tenant_id: tenantId,
        content_id: contentId,
        content_base64: buffer.toString('base64'),
        filename: 'batch.xlsx',
        actor: { id: 'cust', roles: [] },
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ received: 1, matched: 1, filename: 'batch.xlsx' });

    const invalidB64 = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill/upload-excel',
      headers,
      payload: {
        tenant_id: tenantId,
        content_id: contentId,
        content_base64: 'not-base64!!',
        actor: { id: 'cust', roles: [] },
      },
    });
    expect(invalidB64.statusCode).toBe(422);
    expect(
      ((invalidB64.json() as { detail: { errors: Array<Record<string, unknown>> } }).detail.errors)[0],
    ).toMatchObject({ field: 'file', message: 'content_base64 is not valid base64' });

    const invalidBook = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill/upload-excel',
      headers,
      payload: {
        tenant_id: tenantId,
        content_id: contentId,
        content_base64: Buffer.from('not a workbook').toString('base64'),
        actor: { id: 'cust', roles: [] },
      },
    });
    expect(invalidBook.statusCode).toBe(422);
    expect(
      ((invalidBook.json() as { detail: { message: string; errors: Array<Record<string, unknown>> } }).detail),
    ).toMatchObject({ message: 'Excel validation failed' });
  });

  it('creates synchronous backfill import jobs with completed and failed terminal views', async () => {
    externals.add(contentId);
    const csv = `${HEADER}\njob-post,2026-09-13T10:00:00Z,7,,,,,,\n`;
    const created = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill/jobs',
      payload: {
        tenant_id: tenantId,
        content_id: contentId,
        format: 'csv',
        csv,
        filename: 'job.csv',
        actor: { id: 'cust', roles: [] },
      },
    });
    expect(created.statusCode).toBe(201);
    const job = created.json() as Record<string, unknown>;
    jobIds.push(String(job.job_id));
    expect(job).toMatchObject({
      status: 'completed',
      format: 'csv',
      filename: 'job.csv',
      received: 1,
      matched: 1,
      orphan: 0,
      upserted: 0,
      row_count: 1,
      requested_by: 'cust',
      error: null,
      errors: null,
    });

    const failed = await app.inject({
      method: 'POST',
      url: '/api/effects/backfill/jobs',
      payload: {
        tenant_id: tenantId,
        content_id: contentId,
        format: 'csv',
        csv: `${HEADER}\njob-bad,2026-09-13T10:00:00Z,abc,,,,,,\n`,
        actor: { id: 'cust', roles: [] },
      },
    });
    expect(failed.statusCode).toBe(201);
    const failedJob = failed.json() as Record<string, unknown>;
    jobIds.push(String(failedJob.job_id));
    expect(failedJob.status).toBe('failed');
    expect(failedJob.received).toBe(0);
    expect(Array.isArray(failedJob.errors)).toBe(true);
    expect(String(failedJob.error)).toContain('CSV validation failed');

    const listed = await app.inject({
      method: 'GET',
      url: `/api/effects/backfill/jobs?tenant_id=${tenantId}&content_id=${contentId}`,
    });
    expect(listed.statusCode).toBe(200);
    expect((listed.json() as { count: number }).count).toBeGreaterThanOrEqual(2);

    const fetched = await app.inject({
      method: 'GET',
      url: `/api/effects/backfill/jobs/${String(job.job_id)}?tenant_id=${tenantId}`,
    });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json()).toMatchObject({ job_id: job.job_id });

    const wrongTenant = await app.inject({
      method: 'GET',
      url: `/api/effects/backfill/jobs/${String(job.job_id)}?tenant_id=${otherTenantId}`,
    });
    expect(wrongTenant.statusCode).toBe(404);

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = ANY($1) ORDER BY created_at`,
      [jobIds],
    );
    const actions = audits.rows.map((row) => row.action);
    expect(actions).toContain('import.job_created');
    expect(actions).toContain('import.job_completed');
    expect(actions).toContain('import.job_failed');
  });
});
