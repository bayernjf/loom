import { createHash } from 'node:crypto';

import type { Pool } from 'pg';

export const STAFF_KEY_PREFIX = 'loom_staff_';

export interface StaffActor {
  id: string;
  staffId: string;
  staffName: string;
  roles: string[];
}

export function hashKey(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

export function parseBearer(authorization: string | undefined | null): string | null {
  if (!authorization) return null;
  const parts = authorization.split(' ', 2);
  if (parts.length !== 2 || parts[0] !== 'Bearer') return null;
  const token = (parts[1] ?? '').trim();
  return token || null;
}

export function isStaffToken(token: string | null | undefined): token is string {
  return Boolean(token && token.startsWith(STAFF_KEY_PREFIX));
}

export async function verifyStaffKey(
  pool: Pool,
  plaintext: string,
): Promise<StaffActor | null> {
  if (!isStaffToken(plaintext)) return null;
  const result = await pool.query<{
    staff_id: string;
    staff_name: string;
    roles: unknown;
  }>(
    `UPDATE staff_api_keys
        SET last_used_at = now()
      WHERE key_hash = $1
        AND status = 'active'
      RETURNING staff_id, staff_name, roles`,
    [hashKey(plaintext)],
  );
  const row = result.rows[0];
  if (!row) return null;
  const roles = Array.isArray(row.roles) ? row.roles.map((role) => String(role)) : [];
  return {
    id: row.staff_id,
    staffId: row.staff_id,
    staffName: row.staff_name,
    roles,
  };
}

export function hasRole(actor: { roles: readonly string[] }, role: string): boolean {
  return actor.roles.includes(role);
}

export function parseRolesParam(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const raw = Array.isArray(value) ? value : [value];
  return raw.flatMap((item) => String(item).split(',')).map((item) => item.trim()).filter(Boolean);
}