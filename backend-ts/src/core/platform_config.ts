import type { Pool, PoolClient } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export const FIT_DIMS = ['traffic', 'safe', 'conv', 'load'] as const;
export const SUM_TOLERANCE = 1e-9;
export const POOL_KEYS = [
  'goal', 'action', 'struct', 'intensity', 'rhythm', 'tone', 'emotion', 'style',
  'perspective', 'stage', 'title', 'hook', 'opening', 'mid1', 'mid2', 'mid3', 'ending',
] as const;
export const GOAL_CODES = ['ENGAGEMENT', 'CONVERSION', 'EDUCATION', 'TRUST', 'RETENTION'] as const;

function isoWithOffset(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().replace('Z', '+00:00');
}

export function requireOperations(actor: Actor): void {
  if (!actor.roles.includes('operations')) throw new AppError(403, 'requires operations role');
}

export function requireDictionaryAdmin(actor: Actor): void {
  if (!actor.roles.includes('dictionary_admin')) {
    throw new AppError(403, 'requires dictionary_admin role');
  }
}

export function validateFitWeights(weights: unknown): string[] {
  const violations: string[] = [];
  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) {
    return ['missing_fit_dims:' + FIT_DIMS.join(',')];
  }
  const map = weights as Record<string, unknown>;
  const missing = FIT_DIMS.filter((dim) => !(dim in map));
  if (missing.length) violations.push(`missing_fit_dims:${missing.join(',')}`);
  for (const [key, value] of Object.entries(map)) {
    if (!(FIT_DIMS as readonly string[]).includes(key)) {
      violations.push(`unknown_fit_dim:${key}`);
    } else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      violations.push(`weight_out_of_range:${key}`);
    }
  }
  if (missing.length === 0) {
    const total = FIT_DIMS.reduce((sum, dim) => sum + Number(map[dim]), 0);
    if (Math.abs(total - 1.0) > SUM_TOLERANCE) violations.push('weight_sum_not_1');
  }
  return violations;
}

export async function listFitWeights(pool: Pool) {
  const result = await pool.query<{ goal: string; weights: Record<string, number>; updated_by: string | null }>(
    'SELECT goal, weights, updated_by FROM goal_fit_weights ORDER BY goal',
  );
  return result.rows.map((row) => ({ goal: row.goal, weights: row.weights, updated_by: row.updated_by }));
}

export async function putFitWeights(
  pool: Pool,
  goal: string,
  weights: Record<string, unknown>,
  actor: Actor,
  via: 'staff_token' | 'declared',
) {
  requireOperations(actor);
  const violations = validateFitWeights(weights);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const goalRow = await client.query('SELECT status FROM content_goals WHERE code = $1', [goal]);
    if (goalRow.rows.length === 0 || goalRow.rows[0].status !== 'active') {
      throw new AppError(404, `goal not found or archived: ${goal}`);
    }
    if (violations.length) throw new AppError(422, { violations });
    const existing = await client.query<{ weights: Record<string, number> }>(
      'SELECT weights FROM goal_fit_weights WHERE goal = $1 FOR UPDATE',
      [goal],
    );
    const before = existing.rows[0]?.weights ?? null;
    await client.query(
      `INSERT INTO goal_fit_weights (goal, weights, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, now())
       ON CONFLICT (goal) DO UPDATE
          SET weights = EXCLUDED.weights, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [goal, JSON.stringify(weights), actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'fit_weights.put',
      entityType: 'goal_fit_weight',
      entityId: goal,
      detail: { weights, weights_before: before },
      via,
    });
    await client.query('COMMIT');
    return { goal, weights };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listSlotTypeDefaults(pool: Pool) {
  const result = await pool.query<{
    slot_type: string;
    daily_limit_min: number | null;
    daily_limit_max: number | null;
    defaults: Record<string, unknown>;
  }>(
    `SELECT slot_type, daily_limit_min, daily_limit_max, defaults
       FROM slot_type_defaults ORDER BY slot_type`,
  );
  return result.rows;
}

export interface SlotTypeDefaultInput {
  slot_type: string;
  daily_limit_min: number | null;
  daily_limit_max: number | null;
  defaults: Record<string, unknown>;
  actor: Actor;
}

export async function putSlotTypeDefault(
  pool: Pool,
  input: SlotTypeDefaultInput,
  via: 'staff_token' | 'declared',
) {
  requireOperations(input.actor);
  if (
    input.daily_limit_min !== null &&
    input.daily_limit_max !== null &&
    input.daily_limit_min > input.daily_limit_max
  ) {
    throw new AppError(422, { violations: ['daily_limit_min_gt_max'] });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<{
      slot_type: string;
      daily_limit_min: number | null;
      daily_limit_max: number | null;
      defaults: Record<string, unknown>;
    }>(
      `INSERT INTO slot_type_defaults
         (slot_type, daily_limit_min, daily_limit_max, defaults, updated_by, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, now())
       ON CONFLICT (slot_type) DO UPDATE
          SET daily_limit_min = EXCLUDED.daily_limit_min,
              daily_limit_max = EXCLUDED.daily_limit_max,
              defaults = EXCLUDED.defaults,
              updated_by = EXCLUDED.updated_by,
              updated_at = now()
       RETURNING slot_type, daily_limit_min, daily_limit_max, defaults`,
      [input.slot_type, input.daily_limit_min, input.daily_limit_max, JSON.stringify(input.defaults), input.actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: input.actor.id,
      actorRoles: input.actor.roles,
      action: 'slot_type_default.put',
      entityType: 'slot_type_default',
      entityId: input.slot_type,
      detail: { daily_limit_min: input.daily_limit_min, daily_limit_max: input.daily_limit_max },
      via,
    });
    await client.query('COMMIT');
    return result.rows[0]!;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listPcpTemplates(pool: Pool) {
  const result = await pool.query<{
    template_id: string;
    code: string;
    name: string;
    weights: Record<string, unknown>;
  }>(
    `SELECT template_id, code, name, weights
       FROM pcp_templates WHERE status = 'active' ORDER BY code`,
  );
  return result.rows;
}

export interface PoolOptionRow {
  pool: string;
  options: unknown;
  status: string;
  updated_by: string | null;
  updated_at: Date | string | null;
}

export function toPoolOptionView(row: PoolOptionRow) {
  return {
    pool: row.pool,
    options: Array.isArray(row.options) ? row.options : [],
    status: row.status,
    updated_by: row.updated_by,
    updated_at: isoWithOffset(row.updated_at),
  };
}

export async function listPoolOptions(pool: Pool, includeArchived = false) {
  let sql = `SELECT pool, options, status, updated_by, updated_at FROM pool_options`;
  if (!includeArchived) sql += ` WHERE status = 'active'`;
  sql += ` ORDER BY pool`;
  const result = await pool.query<PoolOptionRow>(sql);
  return result.rows.map(toPoolOptionView);
}

export function normalizePoolOptions(options: unknown): string[] {
  if (options === null || options === undefined) return [];
  if (!Array.isArray(options)) throw new AppError(422, 'options must be a list of strings');
  const cleaned: string[] = [];
  for (const item of options) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new AppError(422, 'options must be non-empty strings');
    }
    const value = item.trim();
    if (cleaned.includes(value)) throw new AppError(422, `duplicate option in pool: ${value}`);
    cleaned.push(value);
  }
  return cleaned;
}

export async function upsertPoolOption(
  pool: Pool,
  rawPool: string,
  rawOptions: unknown,
  actor: Actor,
  via: 'staff_token' | 'declared',
) {
  requireDictionaryAdmin(actor);
  const poolKey = (rawPool ?? '').trim().toLowerCase();
  if (!(POOL_KEYS as readonly string[]).includes(poolKey)) {
    throw new AppError(422, `unknown pool: '${poolKey}'; the 17 pools are fixed by Q40`);
  }
  const values = normalizePoolOptions(rawOptions);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO pool_options (pool, options, status, updated_by, updated_at)
       VALUES ($1, $2::jsonb, 'active', $3, now())
       ON CONFLICT (pool) DO UPDATE
          SET options = EXCLUDED.options, status = 'active', updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [poolKey, JSON.stringify(values), actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pool_option.upsert',
      entityType: 'pool_option',
      entityId: poolKey,
      detail: { options: values, count: values.length },
      via,
    });
    const row = await client.query<PoolOptionRow>(
      'SELECT pool, options, status, updated_by, updated_at FROM pool_options WHERE pool = $1',
      [poolKey],
    );
    await client.query('COMMIT');
    return toPoolOptionView(row.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archivePoolOption(
  pool: Pool,
  poolKey: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
) {
  requireDictionaryAdmin(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query<PoolOptionRow>(
      'SELECT pool, options, status, updated_by, updated_at FROM pool_options WHERE pool = $1 FOR UPDATE',
      [poolKey],
    );
    if (current.rows.length === 0) throw new AppError(404, 'pool not found');
    await client.query(
      `UPDATE pool_options SET status = 'archived', updated_by = $2, updated_at = now() WHERE pool = $1`,
      [poolKey, actor.id],
    );
    const kept = Array.isArray(current.rows[0]!.options) ? (current.rows[0]!.options as unknown[]).length : 0;
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pool_option.archive',
      entityType: 'pool_option',
      entityId: poolKey,
      detail: { kept_options: kept },
      via,
    });
    const row = await client.query<PoolOptionRow>(
      'SELECT pool, options, status, updated_by, updated_at FROM pool_options WHERE pool = $1',
      [poolKey],
    );
    await client.query('COMMIT');
    return toPoolOptionView(row.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
