import type { Pool } from 'pg';

import { AppError } from '../errors.js';

export const INTAKE_STATES = new Set([
  'draft', 'ai_recognizing', 'pending_confirm', 'pending_params', 'pending_quota',
  'submitted', 'in_review', 'need_more_info', 'approved', 'modeling', 'stored',
  'store_failed', 'rejected', 'archived', 'category_creating',
]);

const TRANSITIONS: Record<string, string[]> = {
  draft: ['submit'],
  ai_recognizing: ['wf01_confirm', 'wf01_missing_params', 'wf01_quota', 'wf01_cold_start'],
  pending_confirm: ['ops_confirm', 'auto_confirm', 'to_cold_start'],
  pending_params: ['params_completed', 'reject'],
  pending_quota: ['quota_confirmed'],
  submitted: ['send_review'],
  in_review: ['review_need_info', 'review_approve', 'review_reject'],
  need_more_info: ['resubmit'],
  approved: ['start_modeling'],
  modeling: ['model_stored', 'model_failed'],
  store_failed: ['failed_to_info', 'failed_reject'],
  category_creating: ['b2_approved', 'b2_parent_fallback', 'b2_rejected'],
};

interface IntakeRow {
  intake_id: string;
  tenant_id: string;
  status: string;
  profile: unknown;
  category_pending_id: string | null;
  created_at: Date;
}

function intakeView(row: IntakeRow) {
  return {
    intake_id: row.intake_id,
    tenant_id: row.tenant_id,
    status: row.status,
    profile: row.profile,
    category_pending_id: row.category_pending_id,
  };
}

export function parseIntQuery(raw: unknown, name: string, defaultValue: number, min: number, max?: number): number {
  if (raw === undefined) return defaultValue;
  const text = String(raw);
  if (!/^-?\d+$/.test(text)) throw new AppError(422, `${name}: must be an integer`);
  const value = Number(text);
  if (value < min) throw new AppError(422, `${name}: must be >= ${min}`);
  if (max !== undefined && value > max) throw new AppError(422, `${name}: must be <= ${max}`);
  return value;
}

export async function listIntakes(pool: Pool, tenantId: string, limit: number, offset: number) {
  const count = await pool.query<{ total: string }>(
    'SELECT count(*) AS total FROM product_intake_applications WHERE tenant_id = $1',
    [tenantId],
  );
  const rows = await pool.query<IntakeRow>(
    `SELECT intake_id, tenant_id, status, profile, category_pending_id, created_at
       FROM product_intake_applications WHERE tenant_id = $1
      ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [tenantId, limit, offset],
  );
  return { items: rows.rows.map(intakeView), total: Number(count.rows[0]?.total ?? 0), limit, offset };
}

export async function overviewIntakes(pool: Pool, tenantId: string) {
  const rows = await pool.query<{ status: string; count: string }>(
    `SELECT status, count(*) AS count FROM product_intake_applications
      WHERE tenant_id = $1 GROUP BY status`,
    [tenantId],
  );
  const byStatus: Record<string, number> = {};
  let total = 0;
  for (const row of rows.rows) {
    const count = Number(row.count);
    byStatus[row.status] = count;
    total += count;
  }
  return { total, by_status: byStatus };
}

export async function listOpsIntakes(
  pool: Pool,
  status: string | null,
  limit: number,
  offset: number,
) {
  if (status !== null && !INTAKE_STATES.has(status)) {
    throw new AppError(422, `unknown intake status: ${status}`);
  }
  const where = status !== null ? 'WHERE status = $1' : '';
  const params: unknown[] = status !== null ? [status] : [];
  const count = await pool.query<{ total: string }>(
    `SELECT count(*) AS total FROM product_intake_applications ${where}`,
    params,
  );
  params.push(limit, offset);
  const rows = await pool.query<IntakeRow>(
    `SELECT intake_id, tenant_id, status, profile, category_pending_id, created_at
       FROM product_intake_applications ${where}
      ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return {
    items: rows.rows.map((row) => ({ ...intakeView(row), created_at: row.created_at.toISOString() })),
    total: Number(count.rows[0]?.total ?? 0),
    limit,
    offset,
  };
}

export async function getIntake(pool: Pool, intakeId: string) {
  const result = await pool.query<IntakeRow>(
    `SELECT intake_id, tenant_id, status, profile, category_pending_id, created_at
       FROM product_intake_applications WHERE intake_id = $1`,
    [intakeId],
  );
  return result.rows[0] ?? null;
}

export function allowedIntakeEvents(status: string): string[] {
  return TRANSITIONS[status] ?? [];
}

export async function getIntakeProductSpace(pool: Pool, intakeId: string) {
  const result = await pool.query<{
    product_space_id: string; tenant_id: string; intake_id: string;
    lifecycle: string; profile_snapshot: unknown; target_languages: unknown;
  }>(
    `SELECT product_space_id, tenant_id, intake_id, lifecycle,
            profile_snapshot, target_languages
       FROM product_spaces WHERE intake_id = $1`,
    [intakeId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    product_space_id: row.product_space_id,
    tenant_id: row.tenant_id,
    intake_id: row.intake_id,
    lifecycle: row.lifecycle,
    profile_snapshot: row.profile_snapshot,
    target_languages: row.target_languages,
  };
}
