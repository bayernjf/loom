import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import {
  CsvValidationError,
  EffectValidationError,
  ingestCustomerBackfillExcel,
  ingestCustomerBackfillUpload,
} from './effects_ingest.js';

const MAX_STORED_ERRORS = 100;
const WORKER_ACTOR = 'system:import-worker';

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

interface ImportJobPayloadRow extends ImportJobRow {
  payload: string;
}

async function loadJob(pool: Pool, jobId: string): Promise<ImportJobPayloadRow | null> {
  const result = await pool.query<ImportJobPayloadRow>(
    `SELECT ${IMPORT_COLUMNS}, payload FROM import_jobs WHERE job_id = $1`,
    [jobId],
  );
  return result.rows[0] ?? null;
}

export async function createImportJob(
  pool: Pool,
  body: {
    tenant_id: string;
    content_id: string;
    format: 'csv' | 'xlsx';
    csv?: string | null | undefined;
    content_base64?: string | null | undefined;
    filename?: string | null | undefined;
    actor: Actor;
  },
  caller: { actor: Actor; via: 'client_key' | 'staff_token' | 'declared' },
) {
  const payload = body.format === 'csv' ? (body.csv ?? '') : (body.content_base64 ?? '');
  const jobId = randomUUID();
  const same =
    caller.actor.id === body.actor.id
    && caller.actor.roles.length === body.actor.roles.length
    && caller.actor.roles.every((role, idx) => role === body.actor.roles[idx]);
  const extra = same ? {} : { declared_actor: { id: body.actor.id, roles: body.actor.roles } };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query<ImportJobRow>(
      `INSERT INTO import_jobs
         (job_id, tenant_id, content_id, format, payload, filename, status, requested_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, now())
       RETURNING ${IMPORT_COLUMNS}`,
      [
        jobId,
        body.tenant_id,
        body.content_id,
        body.format,
        payload,
        body.filename ?? null,
        body.actor.id,
      ],
    );
    await appendAudit(client, {
      tenantId: body.tenant_id,
      actorId: caller.actor.id,
      actorRoles: caller.actor.roles,
      action: 'import.job_created',
      entityType: 'import_job',
      entityId: jobId,
      detail: {
        format: body.format,
        content_id: body.content_id,
        filename: body.filename ?? null,
        ...extra,
      },
      via: caller.via,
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

export async function failImportJob(
  pool: Pool,
  jobId: string,
  error: string,
  reason: 'enqueue' | 'validation' | 'effect_validation' = 'enqueue',
  errors?: Array<Record<string, unknown>>,
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const storedErrors =
      errors === undefined ? null : JSON.stringify(errors.slice(0, MAX_STORED_ERRORS));
    const updated = await client.query<ImportJobRow>(
      `UPDATE import_jobs
          SET status = 'failed', error = $2, errors = $3, completed_at = now()
        WHERE job_id = $1
        RETURNING ${IMPORT_COLUMNS}`,
      [jobId, error.slice(0, 2000), storedErrors],
    );
    const row = updated.rows[0]!;
    const detail =
      reason === 'enqueue'
        ? { error: error.slice(0, 500) }
        : reason === 'validation'
          ? { reason: 'validation', errors: (errors ?? []).length }
          : { reason: 'effect_validation' };
    await appendAudit(client, {
      tenantId: row.tenant_id,
      actorId: WORKER_ACTOR,
      actorRoles: [],
      action: 'import.job_failed',
      entityType: 'import_job',
      entityId: jobId,
      detail,
      via: 'declared',
    });
    await client.query('COMMIT');
    return jobView(row);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function updateRunningJob(pool: Pool, jobId: string, status: 'running' | 'queued') {
  await pool.query(
    `UPDATE import_jobs SET status = $2, error = NULL WHERE job_id = $1`,
    [jobId, status],
  );
}

async function completeImportJob(
  pool: Pool,
  jobId: string,
  receipt: {
    received: number;
    matched: number;
    orphan: number;
    upserted: number;
    rows: unknown[];
  },
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query<ImportJobRow>(
      `UPDATE import_jobs
          SET status = 'completed', received = $2, matched = $3, orphan = $4,
              upserted = $5, row_count = $6, error = NULL, errors = NULL,
              completed_at = now()
        WHERE job_id = $1
        RETURNING ${IMPORT_COLUMNS}`,
      [
        jobId,
        receipt.received,
        receipt.matched,
        receipt.orphan,
        receipt.upserted,
        receipt.rows.length,
      ],
    );
    const row = updated.rows[0]!;
    await appendAudit(client, {
      tenantId: row.tenant_id,
      actorId: WORKER_ACTOR,
      actorRoles: [],
      action: 'import.job_completed',
      entityType: 'import_job',
      entityId: jobId,
      detail: {
        received: receipt.received,
        matched: receipt.matched,
        upserted: receipt.upserted,
      },
      via: 'declared',
    });
    await client.query('COMMIT');
    return jobView(row);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function processImportJob(pool: Pool, jobId: string, maxRows: number) {
  const job = await loadJob(pool, jobId);
  if (!job) throw new AppError(404, 'import job not found');
  await updateRunningJob(pool, jobId, 'running');
  const caller = { actor: { id: WORKER_ACTOR, roles: [] as string[] }, via: 'declared' as const };
  try {
    const receipt =
      job.format === 'csv'
        ? await ingestCustomerBackfillUpload(
            pool,
            {
              tenant_id: job.tenant_id,
              content_id: job.content_id,
              csv: job.payload,
              filename: job.filename,
              actor: { id: job.requested_by, roles: [] },
            },
            maxRows,
            caller,
          )
        : await ingestCustomerBackfillExcel(
            pool,
            {
              tenant_id: job.tenant_id,
              content_id: job.content_id,
              content_base64: job.payload,
              filename: job.filename,
              actor: { id: job.requested_by, roles: [] },
            },
            maxRows,
            caller,
          );
    return await completeImportJob(pool, jobId, receipt);
  } catch (error) {
    if (error instanceof CsvValidationError) {
      return failImportJob(pool, jobId, error.message, 'validation', error.errors);
    }
    if (error instanceof EffectValidationError) {
      return failImportJob(
        pool,
        jobId,
        error.message,
        'effect_validation',
        [{ index: error.index, field: error.field, message: error.message }],
      );
    }
    await updateRunningJob(pool, jobId, 'queued').catch(() => undefined);
    throw error;
  }
}
