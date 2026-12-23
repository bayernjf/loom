import { randomBytes, randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { hashKey, STAFF_KEY_PREFIX } from './staff_auth.js';
import { AppError } from '../errors.js';

export const INTERNAL_STAFF_ROLES = new Set([
  'operations',
  'platform_admin',
  'product_reviewer',
  'dictionary_admin',
  'internal_compliance',
]);

export interface StaffKeyView {
  key_id: string;
  staff_id: string;
  staff_name: string;
  roles: string[];
  key_prefix: string;
  status: string;
  created_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface StaffKeyIssued extends StaffKeyView {
  secret: string;
}

interface StaffKeyRow {
  key_id: string;
  staff_id: string;
  staff_name: string;
  roles: unknown;
  key_prefix: string;
  status: string;
  created_at: Date | string | null;
  last_used_at: Date | string | null;
  revoked_at: Date | string | null;
}

const COLUMNS = `key_id, staff_id, staff_name, roles, key_prefix, status,
                 created_at, last_used_at, revoked_at`;

function pyIso(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  const iso = new Date(value).toISOString();
  const dot = iso.indexOf('.');
  const base = iso.slice(0, dot);
  const millis = iso.slice(dot + 1, iso.length - 1);
  if (millis === '000') return `${base}+00:00`;
  return `${base}.${millis}000+00:00`;
}

function toView(row: StaffKeyRow): StaffKeyView {
  return {
    key_id: row.key_id,
    staff_id: row.staff_id,
    staff_name: row.staff_name,
    roles: Array.isArray(row.roles) ? row.roles.map((role) => String(role)) : [],
    key_prefix: row.key_prefix,
    status: row.status,
    created_at: pyIso(row.created_at),
    last_used_at: pyIso(row.last_used_at),
    revoked_at: pyIso(row.revoked_at),
  };
}

function assertPlatformAdmin(actor: Actor): void {
  if (!actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires one of roles: platform_admin');
  }
}

export function normalizeRoles(roles: string[]): string[] {
  const cleaned: string[] = [];
  for (const role of roles ?? []) {
    if (!INTERNAL_STAFF_ROLES.has(role)) {
      throw new AppError(422, `unknown or non-internal role: ${role}`);
    }
    if (!cleaned.includes(role)) cleaned.push(role);
  }
  if (cleaned.length === 0) {
    throw new AppError(422, 'staff token must bind at least one internal role');
  }
  return cleaned;
}

export async function issueStaffKey(
  pool: Pool,
  input: { staff_id: string; staff_name: string; roles: string[] },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<StaffKeyIssued> {
  assertPlatformAdmin(actor);
  const staffId = (input.staff_id ?? '').trim();
  const staffName = (input.staff_name ?? '').trim();
  if (!staffId) throw new AppError(422, 'staff_id must not be empty');
  if (!staffName) throw new AppError(422, 'staff_name must not be empty');
  const boundRoles = normalizeRoles(input.roles);
  const plaintext = `${STAFF_KEY_PREFIX}${randomBytes(30).toString('base64url')}`;
  const keyHash = hashKey(plaintext);
  const keyPrefix = plaintext.slice(0, 12);
  const keyId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query<StaffKeyRow>(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status, created_by, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'active', $7, now())
       RETURNING ${COLUMNS}`,
      [keyId, staffId, staffName, JSON.stringify(boundRoles), keyHash, keyPrefix, actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'staff_api_key.issue',
      entityType: 'staff_api_key',
      entityId: keyId,
      detail: {
        staff_id: staffId,
        staff_name: staffName,
        roles: boundRoles,
        key_prefix: keyPrefix,
      },
      via,
    });
    await client.query('COMMIT');
    return { ...toView(inserted.rows[0]!), secret: plaintext };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listStaffKeys(pool: Pool, includeRevoked: boolean): Promise<StaffKeyView[]> {
  const where = includeRevoked ? '' : `WHERE status = 'active'`;
  const result = await pool.query<StaffKeyRow>(
    `SELECT ${COLUMNS} FROM staff_api_keys ${where} ORDER BY created_at DESC`,
  );
  return result.rows.map(toView);
}

export async function revokeStaffKey(
  pool: Pool,
  keyId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<StaffKeyView> {
  assertPlatformAdmin(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<StaffKeyRow>(
      `SELECT ${COLUMNS} FROM staff_api_keys WHERE key_id = $1`,
      [keyId],
    );
    const row = existing.rows[0];
    if (!row) throw new AppError(404, 'staff API key not found');
    let updated = row;
    if (row.status === 'active') {
      const res = await client.query<StaffKeyRow>(
        `UPDATE staff_api_keys
            SET status = 'revoked', revoked_by = $2, revoked_at = now()
          WHERE key_id = $1
         RETURNING ${COLUMNS}`,
        [keyId, actor.id],
      );
      updated = res.rows[0]!;
    }
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'staff_api_key.revoke',
      entityType: 'staff_api_key',
      entityId: keyId,
      detail: { staff_id: row.staff_id, staff_name: row.staff_name },
      via,
    });
    await client.query('COMMIT');
    return toView(updated);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
