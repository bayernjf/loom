import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';

type Actor = { id: string; roles: string[]; via?: CredentialVia };

async function inTx<T>(pool: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function iso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

interface FcwSnapshotRow {
  snapshot_id: string; final_id: string; tenant_id: string; product_space_id: string;
  version: string; status: string; is_active: boolean; platform: string; slot_id: string;
  goal: string; country: string | null; snapshot: unknown; created_by: string | null;
  created_at: Date; revoked_by: string | null; revoked_at: Date | null; revoke_reason: string | null;
}

function fcwSnapshotView(row: FcwSnapshotRow) {
  return {
    snapshot_id: row.snapshot_id, final_id: row.final_id, tenant_id: row.tenant_id,
    product_space_id: row.product_space_id, version: row.version, status: row.status,
    is_active: row.is_active, platform: row.platform, slot_id: row.slot_id, goal: row.goal,
    country: row.country, snapshot: row.snapshot, created_by: row.created_by,
    created_at: iso(row.created_at), revoked_by: row.revoked_by,
    revoked_at: iso(row.revoked_at), revoke_reason: row.revoke_reason,
  };
}

const FCW_COLS = `snapshot_id, final_id, tenant_id, product_space_id, version, status,
  is_active, platform, slot_id, goal, country, snapshot, created_by, created_at,
  revoked_by, revoked_at, revoke_reason`;

export async function revokeFcw(pool: Pool, finalId: string, reason: string, actor: Actor) {
  return inTx(pool, async (c) => {
    if (!actor.roles.includes('operations')) {
      throw new AppError(403, 'operations role required');
    }
    const found = await c.query<FcwSnapshotRow>(
      `SELECT ${FCW_COLS} FROM fcw_snapshots WHERE final_id = $1 FOR UPDATE`, [finalId],
    );
    const snapshot = found.rows[0];
    if (!snapshot) throw new AppError(404, `no FCW snapshot for final_id ${finalId}`);
    if (!snapshot.is_active || snapshot.status !== 'frozen') {
      throw new AppError(409, `FCW ${finalId} snapshot is ${snapshot.status} (is_active=${snapshot.is_active}), only active frozen can be revoked`);
    }
    const updated = await c.query<FcwSnapshotRow>(
      `UPDATE fcw_snapshots
          SET status = 'revoked', is_active = FALSE, revoked_by = $2, revoked_at = now(), revoke_reason = $3
        WHERE snapshot_id = $1 RETURNING ${FCW_COLS}`,
      [snapshot.snapshot_id, actor.id, reason],
    );
    await c.query(
      `INSERT INTO fcw_freeze_logs (log_id, tenant_id, product_space_id, final_id, event, detail, actor_id)
       VALUES ($1, $2, $3, $4, 'revoke', $5::jsonb, $6)`,
      [randomUUID(), snapshot.tenant_id, snapshot.product_space_id, snapshot.final_id,
        JSON.stringify({ version: snapshot.version, reason }), actor.id],
    );
    await appendAudit(c, {
      tenantId: snapshot.tenant_id, actorId: actor.id, actorRoles: actor.roles,
      via: actor.via ?? 'declared', action: 'fcw.revoke', entityType: 'fcw_snapshot',
      entityId: snapshot.final_id, detail: { version: snapshot.version, reason },
    });
    return fcwSnapshotView(updated.rows[0]!);
  });
}

interface PwsSnapshotRow {
  pws_id: string; tenant_id: string; product_space_id: string; version: string; status: string;
  is_active: boolean; pool_id: string | null; fingerprint: string; snapshot: unknown;
  readiness: unknown; refreeze_tier: string | null; reason_code: string | null;
  superseded_by: string | null; created_by: string | null; created_at: Date;
  revoked_by: string | null; revoked_at: Date | null; revoke_reason: string | null;
}

function pwsSnapshotView(row: PwsSnapshotRow) {
  return {
    pws_id: row.pws_id, tenant_id: row.tenant_id, product_space_id: row.product_space_id,
    version: row.version, status: row.status, is_active: row.is_active, pool_id: row.pool_id,
    fingerprint: row.fingerprint, readiness: row.readiness, refreeze_tier: row.refreeze_tier,
    reason_code: row.reason_code, superseded_by: row.superseded_by, created_by: row.created_by,
    created_at: iso(row.created_at), revoked_by: row.revoked_by,
    revoked_at: iso(row.revoked_at), revoke_reason: row.revoke_reason, snapshot: row.snapshot,
  };
}

const PWS_COLS = `pws_id, tenant_id, product_space_id, version, status, is_active, pool_id,
  fingerprint, snapshot, readiness, refreeze_tier, reason_code, superseded_by, created_by,
  created_at, revoked_by, revoked_at, revoke_reason`;

export async function revokePws(pool: Pool, pwsId: string, reason: string, actor: Actor) {
  return inTx(pool, async (c) => {
    if (!actor.roles.includes('operations')) {
      throw new AppError(403, 'operations role required');
    }
    const found = await c.query<PwsSnapshotRow>(
      `SELECT ${PWS_COLS} FROM pws_snapshots WHERE pws_id = $1 FOR UPDATE`, [pwsId],
    );
    const snapshot = found.rows[0];
    if (!snapshot) throw new AppError(404, 'PWS not found');
    if (snapshot.status !== 'frozen' || !snapshot.is_active) {
      throw new AppError(409, `PWS ${pwsId} is ${snapshot.status}, only active frozen can be revoked`);
    }
    const updated = await c.query<PwsSnapshotRow>(
      `UPDATE pws_snapshots
          SET is_active = FALSE, status = 'revoked', revoked_by = $2, revoked_at = now(), revoke_reason = $3
        WHERE pws_id = $1 RETURNING ${PWS_COLS}`,
      [pwsId, actor.id, reason],
    );
    await c.query(
      `INSERT INTO pws_freeze_logs (log_id, tenant_id, product_space_id, pws_id, event, detail, actor_id)
       VALUES ($1, $2, $3, $4, 'revoke', $5::jsonb, $6)`,
      [randomUUID(), snapshot.tenant_id, snapshot.product_space_id, snapshot.pws_id,
        JSON.stringify({ reason }), actor.id],
    );
    await appendAudit(c, {
      tenantId: snapshot.tenant_id, actorId: actor.id, actorRoles: actor.roles,
      via: actor.via ?? 'declared', action: 'pws.revoke', entityType: 'pws_snapshot',
      entityId: snapshot.pws_id, detail: { version: snapshot.version, reason },
    });
    return pwsSnapshotView(updated.rows[0]!);
  });
}
