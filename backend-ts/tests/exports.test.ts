import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('export jobs and FCW export routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-tenant-${suffix}`;
  const productSpaceId = `zz-ps-${suffix}`;
  const publishedIds = [`zz-final-a-${suffix}`, `zz-final-b-${suffix}`];
  const draftId = `zz-final-draft-${suffix}`;
  const jobCsvId = randomUUID();
  const jobJsonId = randomUUID();
  const jobQueuedId = randomUUID();
  const jobFailedId = randomUUID();
  let app: ReturnType<typeof buildApp>;
  const secret = `loom_${randomBytes(24).toString('base64url')}`;
  const auth = { authorization: `Bearer ${secret}` };

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO agent_api_keys (key_id, name, key_hash, key_prefix, status)
       VALUES ($1, 'zz-export-key', $2, $3, 'active')`,
      [randomUUID(), hashKey(secret), secret.slice(0, 12)],
    );
    for (const [finalId, status, createdAt] of [
      [publishedIds[0], 'published', '2026-12-22T10:00:00Z'],
      [publishedIds[1], 'published', '2026-12-22T11:00:00Z'],
      [draftId, 'draft', '2026-12-22T12:00:00Z'],
    ] as const) {
      await pool.query(
        `INSERT INTO final_content_whitelists
           (final_id, tenant_id, product_space_id, pws_id, pwc_id, pcp_id,
            csp_package_id, cstp_package_id, cep_package_id, platform, slot_id,
            goal, score_detail, guards, guards_passed, publish_status, issued_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'tiktok', $10, 'sales',
                 '{}'::jsonb, '{}'::jsonb, true, $11, 'ops', $12)`,
        [
          finalId, tenantId, productSpaceId, `zz-pws-${suffix}`, `zz-pwc-${suffix}`,
          `zz-pcp-${suffix}`, `zz-csp-${suffix}`, `zz-cstp-${suffix}`,
          `zz-cep-${suffix}`, `zz-slot-${finalId}`, status, createdAt,
        ],
      );
    }
    for (const [jobId, format, status, error] of [
      [jobCsvId, 'csv', 'completed', null],
      [jobJsonId, 'json', 'completed', null],
      [jobQueuedId, 'csv', 'queued', null],
      [jobFailedId, 'csv', 'failed', 'disk full'],
    ] as const) {
      await pool.query(
        `INSERT INTO export_jobs
           (job_id, tenant_id, product_space_id, format, status, row_count,
            file_name, requested_by, error, completed_at)
         VALUES ($1, $2, $3, $4, $5, 2, $6, 'ops', $7, now())`,
        [jobId, tenantId, productSpaceId, format, status, `fcw-${tenantId}.${format}`, error],
      );
    }
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM export_jobs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM final_content_whitelists WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM agent_api_keys WHERE key_prefix = $1', [secret.slice(0, 12)]);
    await pool.end();
  });

  it('requires an active agent key and validates paging limits', async () => {
    const noKey = await app.inject({
      method: 'GET',
      url: `/api/exports/fcw.json?tenant_id=${tenantId}`,
    });
    expect(noKey.statusCode).toBe(401);
    expect(noKey.json()).toEqual({ detail: 'invalid or revoked agent API key' });

    const badKey = await app.inject({
      method: 'GET',
      url: `/api/exports/jobs?tenant_id=${tenantId}`,
      headers: { authorization: 'Bearer loom_wrong' },
    });
    expect(badKey.statusCode).toBe(401);

    const tooBig = await app.inject({
      method: 'GET',
      url: `/api/exports/fcw.csv?tenant_id=${tenantId}&limit=100001`,
      headers: auth,
    });
    expect(tooBig.statusCode).toBe(422);
    expect(tooBig.json()).toEqual({ detail: 'limit must be <= 100000 (export_max_rows)' });

    const badJobsLimit = await app.inject({
      method: 'GET',
      url: `/api/exports/jobs?tenant_id=${tenantId}&limit=201`,
      headers: auth,
    });
    expect(badJobsLimit.statusCode).toBe(422);
  });

  it('exports published FCW ids as CSV and JSON with page metadata', async () => {
    const csv = await app.inject({
      method: 'GET',
      url: `/api/exports/fcw.csv?tenant_id=${tenantId}&limit=1&offset=0`,
      headers: auth,
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['x-export-total']).toBe('2');
    expect(csv.headers['x-export-limit']).toBe('1');
    expect(csv.headers['x-export-offset']).toBe('0');
    expect(csv.headers['x-export-has-more']).toBe('true');
    expect(csv.headers['x-export-truncated']).toBe('false');
    expect(csv.headers['content-disposition']).toContain(`filename="fcw-${tenantId}.csv"`);
    expect(csv.body).toBe(`final_id\n${publishedIds[1]}\n`);

    const secondPage = await app.inject({
      method: 'GET',
      url: `/api/exports/fcw.csv?tenant_id=${tenantId}&limit=1&offset=1`,
      headers: auth,
    });
    expect(secondPage.body).toBe(`final_id\n${publishedIds[0]}\n`);

    const json = await app.inject({
      method: 'GET',
      url: `/api/exports/fcw.json?tenant_id=${tenantId}`,
      headers: auth,
    });
    expect(json.statusCode).toBe(200);
    expect(json.json()).toEqual({
      tenant_id: tenantId,
      product_space_id: null,
      count: 2,
      total: 2,
      limit: 100000,
      offset: 0,
      has_more: false,
      final_ids: [publishedIds[1], publishedIds[0]],
    });
    expect(json.body).not.toContain(draftId);
  });

  it('lists and reads tenant-scoped export jobs and downloads completed payloads', async () => {
    const list = await app.inject({
      method: 'GET',
      url: `/api/exports/jobs?tenant_id=${tenantId}`,
      headers: auth,
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as { count: number; jobs: Array<Record<string, unknown>> };
    expect(body.count).toBe(4);
    expect(body.jobs).toContainEqual(
      expect.objectContaining({
        job_id: jobCsvId,
        download_url: `/api/exports/jobs/${jobCsvId}/download?tenant_id=${tenantId}`,
      }),
    );

    const detail = await app.inject({
      method: 'GET',
      url: `/api/exports/jobs/${jobCsvId}?tenant_id=${tenantId}`,
      headers: auth,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ job_id: jobCsvId, status: 'completed', row_count: 2 });

    const crossTenant = await app.inject({
      method: 'GET',
      url: `/api/exports/jobs/${jobCsvId}?tenant_id=other-${suffix}`,
      headers: auth,
    });
    expect(crossTenant.statusCode).toBe(404);
    expect(crossTenant.json()).toEqual({ detail: 'export job not found' });

    const downloadCsv = await app.inject({
      method: 'GET',
      url: `/api/exports/jobs/${jobCsvId}/download?tenant_id=${tenantId}`,
      headers: auth,
    });
    expect(downloadCsv.statusCode).toBe(200);
    expect(downloadCsv.headers['content-disposition']).toContain(
      `filename="fcw-${tenantId}.csv"`,
    );
    expect(downloadCsv.body).toBe(`final_id\n${publishedIds[1]}\n${publishedIds[0]}\n`);

    const downloadJson = await app.inject({
      method: 'GET',
      url: `/api/exports/jobs/${jobJsonId}/download?tenant_id=${tenantId}`,
      headers: auth,
    });
    expect(downloadJson.statusCode).toBe(200);
    expect(downloadJson.json()).toMatchObject({ count: 2, total: 2, has_more: false });

    const notReady = await app.inject({
      method: 'GET',
      url: `/api/exports/jobs/${jobQueuedId}/download?tenant_id=${tenantId}`,
      headers: auth,
    });
    expect(notReady.statusCode).toBe(409);
    expect(notReady.json()).toEqual({ detail: 'export job not ready (status=queued)' });

    const failed = await app.inject({
      method: 'GET',
      url: `/api/exports/jobs/${jobFailedId}/download?tenant_id=${tenantId}`,
      headers: auth,
    });
    expect(failed.statusCode).toBe(409);
    expect(failed.json()).toEqual({ detail: 'disk full' });
  });

  it('creates a synchronous completed export job with audit', async () => {
    const unauthorized = await app.inject({
      method: 'POST', url: '/api/exports/jobs',
      payload: { tenant_id: tenantId, format: 'json', actor: { id: 'ops', roles: [] } },
    });
    expect(unauthorized.statusCode).toBe(401);
    const created = await app.inject({
      method: 'POST', url: '/api/exports/jobs', headers: auth,
      payload: { tenant_id: tenantId, product_space_id: productSpaceId, format: 'json', actor: { id: 'ops', roles: [] } },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as { job_id: string; status: string; row_count: number; file_name: string };
    expect(body).toMatchObject({ status: 'completed', row_count: 2, file_name: `fcw-${tenantId}.json` });
    const audit = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE entity_id = $1`, [body.job_id],
    );
    expect(audit.rows[0]?.action).toBe('export.job_created');
    expect(audit.rows[0]?.detail).toMatchObject({ format: 'json', row_count: 2, total: 2, truncated: false });
  });
});
