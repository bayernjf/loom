import { randomBytes, randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit } from './audit.js';
import { hashKey } from './staff_auth.js';
import { OPERATIONS, PLATFORM_ADMIN, WHITELIST_OWNER, requireAnyRole, type ActorLike } from './rbac.js';

export const CLIENT_KEY_PREFIX = 'loom_client_';
const PREFIX_SHOWN = 12;

export interface ClientKeyRow {
  token_id: string;
  tenant_id: string;
  client_name: string;
  key_prefix: string;
  status: string;
  created_at: Date | string;
  last_used_at: Date | string | null;
  revoked_at: Date | string | null;
}

export function generateClientKey(): { plaintext: string; keyHash: string; keyPrefix: string } {
  const plaintext = `${CLIENT_KEY_PREFIX}${randomBytes(30).toString('base64url')}`;
  return {
    plaintext,
    keyHash: hashKey(plaintext),
    keyPrefix: plaintext.slice(0, PREFIX_SHOWN),
  };
}

export function isClientToken(token: string | null | undefined): token is string {
  return Boolean(token && token.startsWith(CLIENT_KEY_PREFIX));
}

function iso(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().replace('Z', '+00:00');
}

export function toClientKeyView(row: ClientKeyRow): Record<string, unknown> {
  return {
    token_id: row.token_id,
    tenant_id: row.tenant_id,
    client_name: row.client_name,
    key_prefix: row.key_prefix,
    status: row.status,
    created_at: iso(row.created_at),
    last_used_at: iso(row.last_used_at),
    revoked_at: iso(row.revoked_at),
  };
}

export async function issueClientKey(
  pool: Pool,
  input: { tenantId: string; clientName: string },
  actor: ActorLike,
  via: 'staff_token' | 'declared' = 'declared',
): Promise<{ row: ClientKeyRow; secret: string }> {
  requireAnyRole(actor, PLATFORM_ADMIN, OPERATIONS);
  const tenantId = input.tenantId.trim();
  const clientName = input.clientName.trim();
  if (!tenantId) throw new AppError(422, 'tenant_id must not be empty');
  if (!clientName) throw new AppError(422, 'client_name must not be empty');
  const { plaintext, keyHash, keyPrefix } = generateClientKey();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tokenId = randomUUID();
    const result = await client.query<ClientKeyRow>(
      `INSERT INTO client_access_tokens
         (token_id, tenant_id, client_name, key_hash, key_prefix, created_by, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'active')
       RETURNING token_id, tenant_id, client_name, key_prefix, status, created_at, last_used_at, revoked_at`,
      [tokenId, tenantId, clientName, keyHash, keyPrefix, actor.id],
    );
    await appendAudit(client, {
      tenantId,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'client_access_token.issue',
      entityType: 'client_access_token',
      entityId: tokenId,
      detail: { client_name: clientName, key_prefix: keyPrefix },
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

export async function listClientKeys(
  pool: Pool,
  options: { tenantId?: string | null; includeRevoked?: boolean } = {},
): Promise<ClientKeyRow[]> {
  const params: string[] = [];
  const clauses: string[] = [];
  if (options.tenantId !== undefined && options.tenantId !== null) {
    params.push(options.tenantId);
    clauses.push(`tenant_id = $${params.length}`);
  }
  if (!options.includeRevoked) clauses.push("status = 'active'");
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const result = await pool.query<ClientKeyRow>(
    `SELECT token_id, tenant_id, client_name, key_prefix, status, created_at, last_used_at, revoked_at
       FROM client_access_tokens ${where}
      ORDER BY created_at DESC`,
    params,
  );
  return result.rows;
}

export async function revokeClientKey(
  pool: Pool,
  tokenId: string,
  actor: ActorLike,
  via: 'staff_token' | 'declared' = 'declared',
): Promise<ClientKeyRow> {
  requireAnyRole(actor, PLATFORM_ADMIN, OPERATIONS);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<ClientKeyRow>(
      'SELECT token_id, tenant_id, client_name, key_prefix, status, created_at, last_used_at, revoked_at FROM client_access_tokens WHERE token_id = $1 FOR UPDATE',
      [tokenId],
    );
    const row = existing.rows[0];
    if (!row) throw new AppError(404, 'client access token not found');
    const updated = await client.query<ClientKeyRow>(
      `UPDATE client_access_tokens
          SET status = 'revoked', revoked_by = $2, revoked_at = COALESCE(revoked_at, now())
        WHERE token_id = $1
        RETURNING token_id, tenant_id, client_name, key_prefix, status, created_at, last_used_at, revoked_at`,
      [tokenId, actor.id],
    );
    await appendAudit(client, {
      tenantId: row.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'client_access_token.revoke',
      entityType: 'client_access_token',
      entityId: tokenId,
      detail: { client_name: row.client_name },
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

export async function verifyClientKey(
  pool: Pool,
  plaintext: string | null | undefined,
  tenantId?: string | null,
): Promise<{ tokenId: string; tenantId: string; clientName: string; actor: ActorLike } | null> {
  if (!isClientToken(plaintext)) return null;
  const params: string[] = [hashKey(plaintext)];
  let tenantClause = '';
  if (tenantId !== undefined && tenantId !== null) {
    params.push(tenantId);
    tenantClause = ' AND tenant_id = $2';
  }
  const result = await pool.query<{ token_id: string; tenant_id: string; client_name: string }>(
    `UPDATE client_access_tokens
        SET last_used_at = now()
      WHERE key_hash = $1 AND status = 'active'${tenantClause}
      RETURNING token_id, tenant_id, client_name`,
    params,
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    tokenId: row.token_id,
    tenantId: row.tenant_id,
    clientName: row.client_name,
    actor: { id: row.client_name, roles: [WHITELIST_OWNER] },
  };
}
