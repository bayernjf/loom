import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import { appendAudit } from './audit.js';

import { AppError } from '../errors.js';
import { parseBearer, verifyAgentKey } from './api_keys.js';

export interface ExportJobRow {
  job_id: string;
  tenant_id: string;
  product_space_id: string | null;
  format: string;
  status: string;
  row_count: number;
  file_name: string;
  requested_by: string;
  error: string | null;
  created_at: Date | string;
  completed_at: Date | string | null;
}

function iso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

export async function requireExportAgentKey(
  pool: Pool,
  authorization: string | undefined,
): Promise<{ keyId: string; name: string }> {
  const token = parseBearer(authorization ?? null);
  const row = token ? await verifyAgentKey(pool, token) : null;
  if (!row) throw new AppError(401, 'invalid or revoked agent API key');
  return row;
}

function exportMaxRows(): number {
  const raw = process.env.LOOM_EXPORT_MAX_ROWS;
  if (raw && Number.isFinite(Number(raw)) && Number(raw) > 0) return Number(raw);
  return 100000;
}

function queryString(query: Record<string, unknown>, key: string): string | null {
  const raw = query[key];
  return typeof raw === 'string' ? raw : null;
}

function requireTenant(query: Record<string, unknown>): string {
  const tenant = queryString(query, 'tenant_id');
  if (!tenant) throw new AppError(422, 'tenant_id: required');
  return tenant;
}

function parseIntParam(
  raw: unknown,
  name: string,
  opts: { min: number; max?: number; defaultValue?: number },
): number {
  if (raw === undefined) {
    if (opts.defaultValue !== undefined) return opts.defaultValue;
    throw new AppError(422, `${name}: required`);
  }
  const text = String(raw);
  if (!/^-?\d+$/.test(text)) throw new AppError(422, `${name}: must be an integer`);
  const value = Number(text);
  if (value < opts.min) throw new AppError(422, `${name}: must be >= ${opts.min}`);
  if (opts.max !== undefined && value > opts.max) {
    throw new AppError(422, `${name}: must be <= ${opts.max}`);
  }
  return value;
}

export interface ExportPage {
  final_ids: string[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
  truncated: boolean;
}

export async function fetchExportPage(
  pool: Pool,
  opts: {
    tenantId: string;
    productSpaceId: string | null;
    limit: number | null;
    offset: number;
  },
): Promise<ExportPage> {
  const maxRows = exportMaxRows();
  const explicit = opts.limit !== null;
  const effectiveLimit = explicit ? opts.limit! : maxRows;
  const where = [`tenant_id = $1`, `publish_status = 'published'`];
  const params: unknown[] = [opts.tenantId];
  if (opts.productSpaceId) {
    params.push(opts.productSpaceId);
    where.push(`product_space_id = $${params.length}`);
  }
  const count = await pool.query<{ total: string | number }>(
    `SELECT COUNT(*) AS total FROM final_content_whitelists WHERE ${where.join(' AND ')}`,
    params,
  );
  const ids = await pool.query<{ final_id: string }>(
    `SELECT final_id FROM final_content_whitelists
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, effectiveLimit, opts.offset],
  );
  const finalIds = ids.rows.map((row) => row.final_id);
  const total = Number(count.rows[0]?.total ?? 0);
  const hasMore = opts.offset + finalIds.length < total;
  return {
    final_ids: finalIds,
    total,
    limit: effectiveLimit,
    offset: opts.offset,
    has_more: hasMore,
    truncated: hasMore && !explicit && opts.offset === 0,
  };
}

export function parseFcwQuery(query: Record<string, unknown>): {
  tenantId: string;
  productSpaceId: string | null;
  limit: number | null;
  offset: number;
} {
  const tenantId = requireTenant(query);
  const productSpaceId = queryString(query, 'product_space_id') || null;
  const maxRows = exportMaxRows();
  let limit: number | null = null;
  if (query.limit !== undefined) {
    limit = parseIntParam(query.limit, 'limit', { min: 1 });
    if (limit > maxRows) {
      throw new AppError(422, `limit must be <= ${maxRows} (export_max_rows)`);
    }
  }
  const offset = parseIntParam(query.offset, 'offset', { min: 0, defaultValue: 0 });
  return { tenantId, productSpaceId, limit, offset };
}

export function renderCsv(finalIds: string[]): string {
  const quote = (value: string) =>
    /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  return ['final_id', ...finalIds.map(quote)].join('\n') + '\n';
}

export function renderJson(
  tenantId: string,
  productSpaceId: string | null,
  page: ExportPage,
): Record<string, unknown> {
  return {
    tenant_id: tenantId,
    product_space_id: productSpaceId,
    count: page.final_ids.length,
    total: page.total,
    limit: page.limit,
    offset: page.offset,
    has_more: page.has_more,
    final_ids: page.final_ids,
  };
}

export function contentDisposition(filename: string): string {
  const raw = filename.replace(/[\r\n]/g, '');
  const fallback = raw.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+|[._]+$/g, '') || 'export';
  const encoded = encodeURIComponent(raw);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function pageHeaders(page: ExportPage, filename: string): Record<string, string> {
  return {
    'Content-Disposition': contentDisposition(filename),
    'X-Export-Total': String(page.total),
    'X-Export-Limit': String(page.limit),
    'X-Export-Offset': String(page.offset),
    'X-Export-Has-More': page.has_more ? 'true' : 'false',
    'X-Export-Truncated': page.truncated ? 'true' : 'false',
  };
}

export function jobView(job: ExportJobRow): Record<string, unknown> {
  return {
    job_id: job.job_id,
    tenant_id: job.tenant_id,
    product_space_id: job.product_space_id,
    format: job.format,
    status: job.status,
    row_count: job.row_count,
    file_name: job.file_name,
    requested_by: job.requested_by,
    error: job.error,
    created_at: iso(job.created_at),
    completed_at: iso(job.completed_at),
    download_url: `/api/exports/jobs/${job.job_id}/download?tenant_id=${job.tenant_id}`,
  };
}

export async function listExportJobs(pool: Pool, query: Record<string, unknown>) {
  const tenantId = requireTenant(query);
  const limit = parseIntParam(query.limit, 'limit', { min: 1, max: 200, defaultValue: 50 });
  const offset = parseIntParam(query.offset, 'offset', { min: 0, defaultValue: 0 });
  const result = await pool.query<ExportJobRow>(
    `SELECT job_id, tenant_id, product_space_id, format, status, row_count,
            file_name, requested_by, error, created_at, completed_at
       FROM export_jobs
      WHERE tenant_id = $1
      ORDER BY created_at DESC
      LIMIT $2 OFFSET $3`,
    [tenantId, limit, offset],
  );
  return {
    tenant_id: tenantId,
    count: result.rows.length,
    offset,
    jobs: result.rows.map(jobView),
  };
}

export async function getScopedExportJob(
  pool: Pool,
  jobId: string,
  tenantId: string,
): Promise<ExportJobRow> {
  const result = await pool.query<ExportJobRow>(
    `SELECT job_id, tenant_id, product_space_id, format, status, row_count,
            file_name, requested_by, error, created_at, completed_at
       FROM export_jobs
      WHERE job_id = $1 AND tenant_id = $2`,
    [jobId, tenantId],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'export job not found');
  return row;
}

export async function getExportJob(pool: Pool, jobId: string, query: Record<string, unknown>) {
  const tenantId = requireTenant(query);
  return jobView(await getScopedExportJob(pool, jobId, tenantId));
}

export async function downloadExportJob(
  pool: Pool,
  jobId: string,
  query: Record<string, unknown>,
) {
  const tenantId = requireTenant(query);
  const job = await getScopedExportJob(pool, jobId, tenantId);
  if (job.status === 'failed') {
    throw new AppError(409, job.error || 'export job failed');
  }
  if (job.status !== 'completed') {
    throw new AppError(409, `export job not ready (status=${job.status})`);
  }
  const page = await fetchExportPage(pool, {
    tenantId: job.tenant_id,
    productSpaceId: job.product_space_id,
    limit: null,
    offset: 0,
  });
  if (job.format === 'json') {
    return {
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(renderJson(job.tenant_id, job.product_space_id, page), null, 2) + '\n',
      headers: pageHeaders(page, job.file_name),
    };
  }
  return {
    contentType: 'text/csv; charset=utf-8',
    body: renderCsv(page.final_ids),
    headers: pageHeaders(page, job.file_name),
  };
}

export async function createExportJob(
  pool: Pool,
  input: { tenant_id: string; product_space_id?: string | null | undefined; format: 'csv' | 'json'; actor: { id: string; roles: string[] } },
  via: 'agent_key' | 'declared',
) {
  const page = await fetchExportPage(pool, {
    tenantId: input.tenant_id,
    productSpaceId: input.product_space_id ?? null,
    limit: null,
    offset: 0,
  });
  const jobId = randomUUID();
  const fileName = `fcw-${input.tenant_id}.${input.format}`;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query<ExportJobRow>(
      `INSERT INTO export_jobs
         (job_id, tenant_id, product_space_id, format, status, row_count, file_name,
          requested_by, completed_at)
       VALUES ($1, $2, $3, $4, 'completed', $5, $6, $7, now())
       RETURNING job_id, tenant_id, product_space_id, format, status, row_count,
                 file_name, requested_by, error, created_at, completed_at`,
      [jobId, input.tenant_id, input.product_space_id ?? null, input.format,
        page.final_ids.length, fileName, input.actor.id],
    );
    await appendAudit(client, {
      tenantId: input.tenant_id, actorId: input.actor.id, actorRoles: [],
      via, action: 'export.job_created', entityType: 'export_job', entityId: jobId,
      detail: {
        format: input.format, row_count: page.final_ids.length,
        product_space_id: input.product_space_id ?? null,
        total: page.total, limit: page.limit, truncated: page.truncated,
      },
    });
    await client.query('COMMIT');
    return jobView(inserted.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
