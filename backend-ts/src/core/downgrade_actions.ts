import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface DowngradeActionView {
  code: string;
  name: string | null;
  why: string | null;
  status: string;
  updated_at: string | null;
}

interface DowngradeActionRow {
  code: string;
  name: string | null;
  why: string | null;
  status: string;
  updated_at: Date | string | null;
}

const COLUMNS = `code, name, why, status, updated_at`;
const CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,31}$/;

function pyIso(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  const iso = new Date(value).toISOString();
  const dot = iso.indexOf('.');
  const base = iso.slice(0, dot);
  const millis = iso.slice(dot + 1, iso.length - 1);
  if (millis === '000') return `${base}+00:00`;
  return `${base}.${millis}000+00:00`;
}

function toView(row: DowngradeActionRow): DowngradeActionView {
  return {
    code: row.code,
    name: row.name ?? null,
    why: row.why ?? null,
    status: row.status,
    updated_at: pyIso(row.updated_at),
  };
}

function assertDictAdmin(actor: Actor): void {
  if (!actor.roles.includes('dictionary_admin')) {
    throw new AppError(403, 'requires one of roles: dictionary_admin');
  }
}

export async function listDowngradeActions(
  pool: Pool,
  includeArchived: boolean,
): Promise<DowngradeActionView[]> {
  const where = includeArchived ? '' : `WHERE status = 'active'`;
  const result = await pool.query<DowngradeActionRow>(
    `SELECT ${COLUMNS} FROM downgrade_actions ${where} ORDER BY code`,
  );
  return result.rows.map(toView);
}

export async function upsertDowngradeAction(
  pool: Pool,
  input: { code: string; name?: string | null | undefined; why?: string | null | undefined },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<DowngradeActionView> {
  assertDictAdmin(actor);
  const code = (input.code ?? '').trim().toUpperCase();
  if (!CODE_PATTERN.test(code)) {
    throw new AppError(422, `code must be UPPER_SNAKE_CASE: '${code}'`);
  }
  const name = (input.name ?? '').trim() || null;
  const why = (input.why ?? '').trim() || null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<DowngradeActionRow>(
      `INSERT INTO downgrade_actions (code, name, why, status, updated_at)
       VALUES ($1, $2, $3, 'active', now())
       ON CONFLICT (code) DO UPDATE
          SET name = EXCLUDED.name,
              why = EXCLUDED.why,
              status = 'active',
              updated_at = now()
       RETURNING ${COLUMNS}`,
      [code, name, why],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'downgrade_action.upsert',
      entityType: 'downgrade_action',
      entityId: code,
      detail: { name, why },
      via,
    });
    await client.query('COMMIT');
    return toView(result.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archiveDowngradeAction(
  pool: Pool,
  code: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<DowngradeActionView> {
  assertDictAdmin(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<DowngradeActionRow>(
      `UPDATE downgrade_actions
          SET status = 'archived', updated_at = now()
        WHERE code = $1
       RETURNING ${COLUMNS}`,
      [code],
    );
    if (result.rows.length === 0) {
      throw new AppError(404, 'downgrade action not found');
    }
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'downgrade_action.archive',
      entityType: 'downgrade_action',
      entityId: code,
      detail: {},
      via,
    });
    await client.query('COMMIT');
    return toView(result.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
