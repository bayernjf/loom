import { randomUUID } from 'node:crypto';

import type { Kysely } from 'kysely';
import type { Pool } from 'pg';

import type { Database } from '../db.js';
import { AppError } from '../errors.js';
import type { Actor } from './config_center.js';

export const GOAL_CODES = ['ENGAGEMENT', 'CONVERSION', 'EDUCATION', 'TRUST', 'RETENTION'] as const;
export type GoalCode = (typeof GOAL_CODES)[number];

export const contentGoalsReadRoles = ['dictionary_admin', 'platform_admin', 'operations'] as const;

export interface ContentGoalRow {
  code: string;
  color: string | null;
  ratio_min: number | null;
  ratio_max: number | null;
  status: string;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface ContentGoalView {
  code: string;
  color: string | null;
  ratio_min: number | null;
  ratio_max: number | null;
  status: string;
}

export interface GoalUpsertInput {
  code: GoalCode;
  color: string | null;
  ratio_min: number | null;
  ratio_max: number | null;
  actor: Actor;
}

function toView(row: ContentGoalRow): ContentGoalView {
  return {
    code: row.code,
    color: row.color,
    ratio_min: row.ratio_min,
    ratio_max: row.ratio_max,
    status: row.status,
  };
}

export async function listContentGoals(
  db: Kysely<Database>,
  includeArchived = false,
): Promise<ContentGoalView[]> {
  let query = db.selectFrom('content_goals').selectAll();
  if (!includeArchived) query = query.where('status', '=', 'active');
  const rows = await query.orderBy('code').execute();
  return rows.map((row) => toView(row as ContentGoalRow));
}

function assertGoalEditor(actor: Actor): void {
  if (!actor.roles.includes('dictionary_admin')) {
    throw new AppError(403, 'contentGoals edit requires dictionary_admin role');
  }
}

export async function upsertContentGoal(
  pool: Pool,
  input: GoalUpsertInput,
  via: 'staff_token' | 'declared',
): Promise<ContentGoalView> {
  assertGoalEditor(input.actor);
  if (
    input.ratio_min !== null &&
    input.ratio_max !== null &&
    input.ratio_min > input.ratio_max
  ) {
    throw new AppError(422, 'ratio_min must be <= ratio_max');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<ContentGoalRow>(
      `INSERT INTO content_goals (code, color, ratio_min, ratio_max, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'active', now(), now())
       ON CONFLICT (code) DO UPDATE
          SET color = EXCLUDED.color,
              ratio_min = EXCLUDED.ratio_min,
              ratio_max = EXCLUDED.ratio_max,
              status = 'active',
              updated_at = now()
       RETURNING code, color, ratio_min, ratio_max, status, created_at, updated_at`,
      [input.code, input.color, input.ratio_min, input.ratio_max],
    );
    const row = result.rows[0]!;
    await client.query(
      `INSERT INTO audit_logs
         (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
       VALUES ($1, '_platform', $2, $3::jsonb, 'content_goal.upsert', 'content_goal', $4, $5::jsonb, now())`,
      [
        randomUUID(),
        input.actor.id,
        JSON.stringify(input.actor.roles),
        input.code,
        JSON.stringify({
          color: row.color,
          ratio_min: row.ratio_min,
          ratio_max: row.ratio_max,
          _actor_via: via,
        }),
      ],
    );
    await client.query('COMMIT');
    return toView(row);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archiveContentGoal(
  pool: Pool,
  code: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<void> {
  assertGoalEditor(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE content_goals
          SET status = 'archived', updated_at = now()
        WHERE code = $1`,
      [code],
    );
    if (result.rowCount === 0) throw new AppError(404, 'content goal not found');
    await client.query(
      `INSERT INTO audit_logs
         (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
       VALUES ($1, '_platform', $2, $3::jsonb, 'content_goal.archive', 'content_goal', $4, $5::jsonb, now())`,
      [
        randomUUID(),
        actor.id,
        JSON.stringify(actor.roles),
        code,
        JSON.stringify({ _actor_via: via }),
      ],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
