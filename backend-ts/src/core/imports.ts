import type { Pool } from 'pg';

import { AppError } from '../errors.js';

interface ImportJobRow {
  job_id: string;
  tenant_id: string;
  content_id: string;
  format: string;
  filename: string | null;
  status: string;
  received: number;
  matched: number;
  orphan: number;
  upserted: number;
  row_count: number;
  requested_by: string;
  error: string | null;
  errors: string | null;
  created_at: Date | string;
  completed_at: Date | string | null;
}

function iso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function parsedErrors(raw: string | null): Array<Record<string, unknown>> | null {
  if (!raw) return null;
  try {
    const loaded = JSON.parse(raw) as unknown;
    if (!Array.isArray(loaded)) return null;
    return loaded.filter(
      (item): item is Record<string, unknown> =>
        typeof item === 'object' && item !== null && !Array.isArray(item),
    );
  } catch {
    return null;
  }
}

function jobView(row: ImportJobRow) {
  return {
    job_id: row.job_id,
    tenant_id: row.tenant_id,
    content_id: row.content_id,
    format: row.format,
    filename: row.filename,
    status: row.status,
    received: row.received,
    matched: row.matched,
    orphan: row.orphan,
    upserted: row.upserted,
    row_count: row.row_count,
    requested_by: row.requested_by,
    error: row.error,
    errors: parsedErrors(row.errors),
    created_at: iso(row.created_at),
    completed_at: iso(row.completed_at),
  };
}

const IMPORT_COLUMNS = `job_id, tenant_id, content_id, format, filename, status,
  received, matched, orphan, upserted, row_count, requested_by, error, errors,
  created_at, completed_at`;

function requireTenant(query: Record<string, unknown>): string {
  const tenant = query.tenant_id;
  if (typeof tenant !== 'string' || !tenant) throw new AppError(422, 'tenant_id: required');
  return tenant;
}

export async function listImportJobs(pool: Pool, query: Record<string, unknown>) {
  const tenantId = requireTenant(query);
  const contentId =
    typeof query.content_id === 'string' && query.content_id ? query.content_id : null;
  let limit = 50;
  if (query.limit !== undefined) {
    const text = String(query.limit);
    if (!/^-?\d+$/.test(text)) throw new AppError(422, 'limit: must be an integer');
    limit = Number(text);
    if (limit < 1 || limit > 200) {
      throw new AppError(422, 'limit: must be between 1 and 200');
    }
  }
  const where = ['tenant_id = $1'];
  const params: unknown[] = [tenantId];
  if (contentId) {
    params.push(contentId);
    where.push(`content_id = $${params.length}`);
  }
  params.push(limit);
  const result = await pool.query<ImportJobRow>(
    `SELECT ${IMPORT_COLUMNS} FROM import_jobs
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT $${params.length}`,
    params,
  );
  return {
    tenant_id: tenantId,
    count: result.rows.length,
    jobs: result.rows.map(jobView),
  };
}

export async function getImportJob(pool: Pool, jobId: string, query: Record<string, unknown>) {
  const tenantId = requireTenant(query);
  const result = await pool.query<ImportJobRow>(
    `SELECT ${IMPORT_COLUMNS} FROM import_jobs WHERE job_id = $1 AND tenant_id = $2`,
    [jobId, tenantId],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'import job not found');
  return jobView(row);
}
