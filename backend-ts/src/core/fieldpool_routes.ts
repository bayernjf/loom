import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface FpRouteItem {
  route: string;
  name: string;
  enabled: boolean;
  sort_order: number;
}

export interface FpRouteView {
  route: string;
  name: string;
  enabled: boolean;
  sort_order: number;
}

function assertOperations(actor: Actor): void {
  if (!actor.roles.includes('operations')) {
    throw new AppError(403, 'requires one of roles: operations');
  }
}

export async function listFpRoutes(pool: Pool): Promise<FpRouteView[]> {
  const result = await pool.query<FpRouteView>(
    `SELECT route, name, enabled, sort_order
       FROM fp_source_routes
      ORDER BY sort_order`,
  );
  return result.rows.map((row) => ({
    route: row.route,
    name: row.name,
    enabled: row.enabled,
    sort_order: row.sort_order,
  }));
}

export async function upsertFpRoute(
  pool: Pool,
  item: FpRouteItem,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ route: string }> {
  assertOperations(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<{ route: string }>(
      `INSERT INTO fp_source_routes (route, name, enabled, sort_order)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (route) DO UPDATE
          SET name = EXCLUDED.name,
              enabled = EXCLUDED.enabled,
              sort_order = EXCLUDED.sort_order
       RETURNING route`,
      [item.route, item.name, item.enabled, item.sort_order],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'fp.route_upsert',
      entityType: 'fp_source_route',
      entityId: item.route,
      detail: { name: item.name, enabled: item.enabled },
      via,
    });
    await client.query('COMMIT');
    return { route: result.rows[0]!.route };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteFpRoute(
  pool: Pool,
  route: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ deleted: string }> {
  assertOperations(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ route: string }>(
      `SELECT route FROM fp_source_routes WHERE route = $1`,
      [route],
    );
    if (existing.rows.length === 0) {
      await client.query('COMMIT');
      return { deleted: route };
    }
    const inUse = await client.query<{ dimension_id: string }>(
      `SELECT dimension_id FROM fp_dimensions WHERE source_route = $1 LIMIT 1`,
      [route],
    );
    if (inUse.rows.length > 0) {
      throw new AppError(409, 'route is referenced by dimensions');
    }
    await client.query(`DELETE FROM fp_source_routes WHERE route = $1`, [route]);
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'fp.route_delete',
      entityType: 'fp_source_route',
      entityId: route,
      via,
    });
    await client.query('COMMIT');
    return { deleted: route };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}