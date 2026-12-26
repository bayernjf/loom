import { randomUUID } from 'node:crypto';

import type { Kysely } from 'kysely';
import type { Pool } from 'pg';

import type { Database } from '../db.js';
import { AppError } from '../errors.js';

const VALUE_TYPES = new Set(['int', 'float', 'bool', 'string', 'json']);

export interface Actor {
  id: string;
  roles: string[];
}

export interface ConfigItemRow {
  key: string;
  category: string;
  value: unknown;
  value_type: string;
  validation: Record<string, unknown> | null;
  source_ref: string;
  version: number;
  updated_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface ConfigItemView {
  key: string;
  category: string;
  value: unknown;
  value_type: string;
  validation: Record<string, unknown> | null;
  source_ref: string;
  version: number;
  updated_by: string | null;
  updated_at: string | null;
}

export interface UpdateConfigInput {
  value: unknown;
  change_note?: string | null;
  actor: Actor;
}

export interface RollbackConfigInput {
  target_version: number;
  change_note?: string | null;
  actor: Actor;
}

export interface ConfigVersionRow {
  version: number;
  value: unknown;
  change_note: string | null;
  changed_by: string | null;
  created_at: Date | string;
}

export interface ConfigVersionView {
  version: number;
  value: unknown;
  change_note: string | null;
  changed_by: string | null;
  created_at: string | null;
}

function isoWithOffset(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().replace('Z', '+00:00');
}

export function toConfigView(row: ConfigItemRow): ConfigItemView {
  return {
    key: row.key,
    category: row.category,
    value: row.value,
    value_type: row.value_type,
    validation: row.validation,
    source_ref: row.source_ref,
    version: row.version,
    updated_by: row.updated_by,
    updated_at: isoWithOffset(row.updated_at),
  };
}

/**
 * Mirrors `backend/app/core/config_center/config_rules.py::coerce`.
 * bool must be explicit; int rejects fractions; string must be non-empty.
 */
export function coerceConfigValue(
  value: unknown,
  valueType: string,
  validation: Record<string, unknown> | null | undefined,
): unknown {
  if (!VALUE_TYPES.has(valueType)) {
    throw new AppError(422, `unknown value_type ${JSON.stringify(valueType)}`);
  }

  let coerced: unknown;
  switch (valueType) {
    case 'bool':
      if (typeof value !== 'boolean') throw new AppError(422, 'expected boolean');
      coerced = value;
      break;
    case 'int':
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        throw new AppError(422, 'expected integer');
      }
      coerced = value;
      break;
    case 'float':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new AppError(422, 'expected number');
      }
      coerced = value;
      break;
    case 'string':
      if (typeof value !== 'string' || value.length === 0) {
        throw new AppError(422, 'expected non-empty string');
      }
      coerced = value;
      break;
    default:
      coerced = value;
  }

  const rules = validation ?? {};
  if ('choices' in rules) {
    const choices = rules.choices;
    if (Array.isArray(choices) && !choices.some((choice) => Object.is(choice, coerced))) {
      throw new AppError(422, `value must be one of ${JSON.stringify(choices)}`);
    }
  }
  if (typeof coerced === 'number' && typeof rules.min === 'number' && coerced < rules.min) {
    throw new AppError(422, `value ${coerced} < min ${rules.min}`);
  }
  if (typeof coerced === 'number' && typeof rules.max === 'number' && coerced > rules.max) {
    throw new AppError(422, `value ${coerced} > max ${rules.max}`);
  }
  return coerced;
}

export async function listConfigItems(
  db: Kysely<Database>,
  category?: string | null,
): Promise<ConfigItemView[]> {
  let query = db.selectFrom('config_items').selectAll();
  if (category !== undefined && category !== null) {
    query = query.where('category', '=', category);
  }
  const rows = await query.orderBy('category').orderBy('key').execute();
  return rows.map((row) => toConfigView(row as ConfigItemRow));
}

export async function getConfigItem(
  db: Kysely<Database>,
  key: string,
): Promise<ConfigItemView> {
  const row = await db
    .selectFrom('config_items')
    .selectAll()
    .where('key', '=', key)
    .executeTakeFirst();
  if (!row) throw new AppError(404, `unknown config key ${key}`);
  return toConfigView(row as ConfigItemRow);
}

export async function updateConfigItem(
  pool: Pool,
  key: string,
  input: UpdateConfigInput,
  via: 'staff_token' | 'declared',
): Promise<ConfigItemView> {
  if (!input.actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires platform_admin role');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<ConfigItemRow>(
      `SELECT key, category, value, value_type, validation, source_ref,
              version, updated_by, created_at, updated_at
         FROM config_items
        WHERE key = $1
        FOR UPDATE`,
      [key],
    );
    const item = existing.rows[0];
    if (!item) throw new AppError(404, `unknown config key ${key}`);

    const coerced = coerceConfigValue(input.value, item.value_type, item.validation);
    const version = item.version + 1;
    await client.query(
      `UPDATE config_items
          SET value = $2::jsonb, version = $3, updated_by = $4, updated_at = now()
        WHERE key = $1`,
      [key, JSON.stringify(coerced), version, input.actor.id],
    );
    await client.query(
      `INSERT INTO config_item_versions
         (version_id, key, version, value, change_note, changed_by, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, now())`,
      [randomUUID(), key, version, JSON.stringify(coerced), input.change_note ?? null, input.actor.id],
    );
    await client.query(
      `INSERT INTO audit_logs
         (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
       VALUES ($1, '_platform', $2, $3::jsonb, 'config.update', 'config_item', $4, $5::jsonb, now())`,
      [
        randomUUID(),
        input.actor.id,
        JSON.stringify(input.actor.roles),
        key,
        JSON.stringify({
          version,
          value: coerced,
          note: input.change_note ?? null,
          _actor_via: via,
        }),
      ],
    );
    const updated = await client.query<ConfigItemRow>(
      `SELECT key, category, value, value_type, validation, source_ref,
              version, updated_by, created_at, updated_at
         FROM config_items
        WHERE key = $1`,
      [key],
    );
    await client.query('COMMIT');
    return toConfigView(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function toVersionView(row: ConfigVersionRow): ConfigVersionView {
  return {
    version: row.version,
    value: row.value,
    change_note: row.change_note,
    changed_by: row.changed_by,
    created_at: isoWithOffset(row.created_at),
  };
}

export async function listConfigHistory(
  db: Kysely<Database>,
  key: string,
): Promise<ConfigVersionView[]> {
  const item = await db
    .selectFrom('config_items')
    .select('key')
    .where('key', '=', key)
    .executeTakeFirst();
  if (!item) throw new AppError(404, `unknown config key ${key}`);
  const rows = await db
    .selectFrom('config_item_versions')
    .select(['version', 'value', 'change_note', 'changed_by', 'created_at'])
    .where('key', '=', key)
    .orderBy('version', 'desc')
    .execute();
  return rows.map((row) => toVersionView(row as unknown as ConfigVersionRow));
}

export async function rollbackConfigItem(
  pool: Pool,
  key: string,
  input: RollbackConfigInput,
  via: 'staff_token' | 'declared',
): Promise<ConfigItemView> {
  if (!input.actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires platform_admin role');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<ConfigItemRow>(
      `SELECT key, category, value, value_type, validation, source_ref,
              version, updated_by, created_at, updated_at
         FROM config_items
        WHERE key = $1
        FOR UPDATE`,
      [key],
    );
    const item = existing.rows[0];
    if (!item) throw new AppError(404, `unknown config key ${key}`);

    const targetResult = await client.query<{ value: unknown }>(
      `SELECT value
         FROM config_item_versions
        WHERE key = $1 AND version = $2`,
      [key, input.target_version],
    );
    const target = targetResult.rows[0];
    if (!target) throw new AppError(404, `${key} v${input.target_version}`);

    const coerced = coerceConfigValue(target.value, item.value_type, item.validation);
    const version = item.version + 1;
    const note = input.change_note || `rollback to v${input.target_version}`;
    await client.query(
      `UPDATE config_items
          SET value = $2::jsonb, version = $3, updated_by = $4, updated_at = now()
        WHERE key = $1`,
      [key, JSON.stringify(coerced), version, input.actor.id],
    );
    await client.query(
      `INSERT INTO config_item_versions
         (version_id, key, version, value, change_note, changed_by, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, now())`,
      [randomUUID(), key, version, JSON.stringify(coerced), note, input.actor.id],
    );
    await client.query(
      `INSERT INTO audit_logs
         (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
       VALUES ($1, '_platform', $2, $3::jsonb, 'config.rollback', 'config_item', $4, $5::jsonb, now())`,
      [
        randomUUID(),
        input.actor.id,
        JSON.stringify(input.actor.roles),
        key,
        JSON.stringify({ version, value: coerced, note, _actor_via: via }),
      ],
    );
    const updated = await client.query<ConfigItemRow>(
      `SELECT key, category, value, value_type, validation, source_ref,
              version, updated_by, created_at, updated_at
         FROM config_items
        WHERE key = $1`,
      [key],
    );
    await client.query('COMMIT');
    return toConfigView(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
