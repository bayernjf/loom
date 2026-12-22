import { randomBytes, randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit } from './audit.js';
import { hashKey, isStaffToken, parseBearer } from './staff_auth.js';
import { PLATFORM_ADMIN, requireAnyRole, type ActorLike } from './rbac.js';

export const AGENT_KEY_PREFIX = 'loom_';
const PREFIX_SHOWN = 12;

export interface AgentKeyRow {
  key_id: string;
  name: string;
  key_prefix: string;
  status: string;
  created_at: Date | string;
  last_used_at: Date | string | null;
  revoked_at: Date | string | null;
}

export function generateAgentKey(): { plaintext: string; keyHash: string; keyPrefix: string } {
  const plaintext = `${AGENT_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  return {
    plaintext,
    keyHash: hashKey(plaintext),
    keyPrefix: plaintext.slice(0, PREFIX_SHOWN),
  };
}

export function isAgentToken(token: string | null | undefined): token is string {
  return Boolean(token && token.startsWith(AGENT_KEY_PREFIX) && !isStaffToken(token));
}

export { parseBearer };

function iso(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().replace('Z', '+00:00');
}

export function toAgentKeyView(row: AgentKeyRow): Record<string, unknown> {
  return {
    key_id: row.key_id,
    name: row.name,
    key_prefix: row.key_prefix,
    status: row.status,
    created_at: iso(row.created_at),
    last_used_at: iso(row.last_used_at),
  };
}

export async function issueAgentKey(
  pool: Pool,
  name: string,
  actor: ActorLike,
  via: 'staff_token' | 'declared' = 'declared',
): Promise<{ row: AgentKeyRow; secret: string }> {
  requireAnyRole(actor, PLATFORM_ADMIN);
  const trimmed = name.trim();
  if (!trimmed) throw new AppError(422, 'agent key name must not be empty');
  const { plaintext, keyHash, keyPrefix } = generateAgentKey();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const keyId = randomUUID();
    const result = await client.query<AgentKeyRow>(
      `INSERT INTO agent_api_keys (key_id, name, key_hash, key_prefix, created_by, status)
       VALUES ($1, $2, $3, $4, $5, 'active')
       RETURNING key_id, name, key_prefix, status, created_at, last_used_at, revoked_at`,
      [keyId, trimmed, keyHash, keyPrefix, actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'agent_api_key.issue',
      entityType: 'agent_api_key',
      entityId: keyId,
      detail: { name: trimmed, key_prefix: keyPrefix },
      via,
    });
    await client.query('COMMIT');
    return { row: result.rows[0]!, secret: plaintext };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listAgentKeys(pool: Pool, includeRevoked = false): Promise<AgentKeyRow[]> {
  const result = await pool.query<AgentKeyRow>(
    `SELECT key_id, name, key_prefix, status, created_at, last_used_at, revoked_at
       FROM agent_api_keys
      ${includeRevoked ? '' : "WHERE status = 'active'"}
      ORDER BY created_at DESC`,
  );
  return result.rows;
}

export async function revokeAgentKey(
  pool: Pool,
  keyId: string,
  actor: ActorLike,
  via: 'staff_token' | 'declared' = 'declared',
): Promise<AgentKeyRow> {
  requireAnyRole(actor, PLATFORM_ADMIN);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<AgentKeyRow>(
      'SELECT key_id, name, key_prefix, status, created_at, last_used_at, revoked_at FROM agent_api_keys WHERE key_id = $1 FOR UPDATE',
      [keyId],
    );
    const row = existing.rows[0];
    if (!row) throw new AppError(404, 'agent API key not found');
    const updated = await client.query<AgentKeyRow>(
      `UPDATE agent_api_keys
          SET status = 'revoked', revoked_by = $2, revoked_at = COALESCE(revoked_at, now())
        WHERE key_id = $1
        RETURNING key_id, name, key_prefix, status, created_at, last_used_at, revoked_at`,
      [keyId, actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'agent_api_key.revoke',
      entityType: 'agent_api_key',
      entityId: keyId,
      detail: { name: row.name },
      via,
    });
    await client.query('COMMIT');
    return updated.rows[0]!;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function verifyAgentKey(
  pool: Pool,
  plaintext: string | null | undefined,
): Promise<{ keyId: string; name: string } | null> {
  if (!plaintext) return null;
  const result = await pool.query<{ key_id: string; name: string }>(
    `UPDATE agent_api_keys
        SET last_used_at = now()
      WHERE key_hash = $1 AND status = 'active'
      RETURNING key_id, name`,
    [hashKey(plaintext)],
  );
  const row = result.rows[0];
  return row ? { keyId: row.key_id, name: row.name } : null;
}
