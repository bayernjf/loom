import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

const LAYER_CODES = ['strategy', 'structure', 'expression', 'compliance'] as const;
const WRITABLE_STATUSES = ['candidate', 'formal', 'frozen'] as const;
const ARCHIVED = 'archived';

export interface LayerItemView {
  item_id: string;
  layer_id: string;
  dimension: string;
  name: string;
  status: string;
}

export interface LayerSpaceView {
  layer_id: string;
  code: string;
  name: string;
  dimensions: string[];
  sort_order: number;
  items: LayerItemView[];
}

export interface LayerItemCreateInput {
  layer_id: string;
  dimension: string;
  name: string;
  status: string | null;
  actor: Actor;
}

export interface LayerItemUpdateInput {
  name?: string | null | undefined;
  status?: string | null | undefined;
  impact_confirmed: boolean;
}

interface LayerRow {
  layer_id: string;
  code: string;
  name: string;
  dimensions: unknown;
  sort_order: number;
}

interface ItemRow {
  item_id: string;
  layer_id: string;
  dimension: string;
  name: string;
  status: string;
}

const ITEM_COLUMNS = `item_id, layer_id, dimension, name, status`;

function toItemView(row: ItemRow): LayerItemView {
  return {
    item_id: row.item_id,
    layer_id: row.layer_id,
    dimension: row.dimension,
    name: row.name,
    status: row.status,
  };
}

function payloadMentions(payload: unknown, name: string): boolean {
  let value = payload;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return false;
    }
  }
  const walk = (current: unknown): boolean => {
    if (Array.isArray(current)) return current.some(walk);
    if (current !== null && typeof current === 'object') {
      return Object.values(current as Record<string, unknown>).some(walk);
    }
    return current === name;
  };
  return walk(value);
}

async function itemRefs(client: Pool | PoolClient, name: string): Promise<number> {
  const result = await client.query<{ payload: unknown }>(
    `SELECT payload FROM packages WHERE status = 'active'`,
  );
  return result.rows.filter((row) => payloadMentions(row.payload, name)).length;
}

export async function listLayerSpaces(pool: Pool): Promise<LayerSpaceView[]> {
  const layers = await pool.query<LayerRow>(
    `SELECT layer_id, code, name, dimensions, sort_order
       FROM layer_spaces
      ORDER BY sort_order`,
  );
  const items = await pool.query<ItemRow>(
    `SELECT ${ITEM_COLUMNS}
       FROM layer_space_items
      ORDER BY layer_id, dimension, name`,
  );
  const byLayer = new Map<string, LayerItemView[]>();
  for (const item of items.rows) {
    const list = byLayer.get(item.layer_id) ?? [];
    list.push(toItemView(item));
    byLayer.set(item.layer_id, list);
  }
  return layers.rows.map((layer) => ({
    layer_id: layer.layer_id,
    code: layer.code,
    name: layer.name,
    dimensions: Array.isArray(layer.dimensions)
      ? layer.dimensions.map((dimension) => String(dimension))
      : [],
    sort_order: Number(layer.sort_order),
    items: byLayer.get(layer.layer_id) ?? [],
  }));
}

export async function getLayerItem(pool: Pool, itemId: string): Promise<LayerItemView> {
  const result = await pool.query<ItemRow>(
    `SELECT ${ITEM_COLUMNS}
       FROM layer_space_items
      WHERE item_id = $1 AND status <> $2`,
    [itemId, ARCHIVED],
  );
  if (result.rows.length === 0) {
    throw new AppError(404, `layer space item not found: ${itemId}`);
  }
  return toItemView(result.rows[0]!);
}

export async function getLayerItemImpact(
  pool: Pool,
  itemId: string,
): Promise<{ item_id: string; active_package_refs: number }> {
  const item = await getLayerItem(pool, itemId);
  return { item_id: item.item_id, active_package_refs: await itemRefs(pool, item.name) };
}

function statusLabel(status: string | null): string {
  return status === null ? 'None' : status;
}

export async function createLayerItem(
  pool: Pool,
  input: LayerItemCreateInput,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<LayerItemView> {
  if (!actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires platform_admin role');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const layerRes = await client.query<LayerRow>(
      `SELECT layer_id, code, name, dimensions, sort_order
         FROM layer_spaces WHERE layer_id = $1`,
      [input.layer_id],
    );
    const layer = layerRes.rows[0];
    if (!layer || !(LAYER_CODES as readonly string[]).includes(layer.code)) {
      throw new AppError(404, `layer space not found: ${input.layer_id}`);
    }
    const dimensions = Array.isArray(layer.dimensions)
      ? layer.dimensions.map((dimension) => String(dimension))
      : [];
    if (!dimensions.includes(input.dimension)) {
      throw new AppError(422, {
        violations: [`unknown_dimension:${input.dimension}:not_in_layer:${layer.code}`],
      });
    }
    if (input.status === null || !(WRITABLE_STATUSES as readonly string[]).includes(input.status)) {
      throw new AppError(422, { violations: [`invalid_status:${statusLabel(input.status)}`] });
    }
    const existingRes = await client.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS}
         FROM layer_space_items
        WHERE layer_id = $1 AND dimension = $2 AND name = $3`,
      [input.layer_id, input.dimension, input.name],
    );
    const existing = existingRes.rows[0];
    if (existing && existing.status !== ARCHIVED) {
      throw new AppError(
        409,
        `layer space item exists: ${input.layer_id}/${input.dimension}/${input.name}`,
      );
    }
    let item: ItemRow;
    if (existing) {
      const revived = await client.query<ItemRow>(
        `UPDATE layer_space_items
            SET status = $2, created_by = $3, updated_at = now()
          WHERE item_id = $1
         RETURNING ${ITEM_COLUMNS}`,
        [existing.item_id, input.status, actor.id],
      );
      item = revived.rows[0]!;
    } else {
      const inserted = await client.query<ItemRow>(
        `INSERT INTO layer_space_items
           (item_id, layer_id, dimension, name, status, created_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now(), now())
         RETURNING ${ITEM_COLUMNS}`,
        [randomUUID(), input.layer_id, input.dimension, input.name, input.status, actor.id],
      );
      item = inserted.rows[0]!;
    }
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'layer_space.item_create',
      entityType: 'layer_space_item',
      entityId: item.item_id,
      detail: { layer: layer.code, dimension: input.dimension, name: input.name },
      via,
    });
    await client.query('COMMIT');
    return toItemView(item);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateLayerItem(
  pool: Pool,
  itemId: string,
  patch: LayerItemUpdateInput,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<LayerItemView> {
  if (!actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires platform_admin role');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existingRes = await client.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS}
         FROM layer_space_items
        WHERE item_id = $1 AND status <> $2`,
      [itemId, ARCHIVED],
    );
    const item = existingRes.rows[0];
    if (!item) throw new AppError(404, `layer space item not found: ${itemId}`);
    const refs = await itemRefs(client, item.name);
    const name = patch.name !== undefined && patch.name !== null ? patch.name : null;
    const status = patch.status !== undefined && patch.status !== null ? patch.status : null;
    const changingIdentity = name !== null && name !== item.name;
    if (changingIdentity && refs > 0 && !patch.impact_confirmed) {
      throw new AppError(409, { active_package_refs: refs, impact_confirmed: false });
    }
    if (status !== null && !(WRITABLE_STATUSES as readonly string[]).includes(status)) {
      throw new AppError(422, { violations: [`invalid_status:${status}`] });
    }
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [itemId];
    if (name !== null) {
      params.push(name);
      sets.push(`name = $${params.length}`);
    }
    if (status !== null) {
      params.push(status);
      sets.push(`status = $${params.length}`);
    }
    const updated = await client.query<ItemRow>(
      `UPDATE layer_space_items
          SET ${sets.join(', ')}
        WHERE item_id = $1
       RETURNING ${ITEM_COLUMNS}`,
      params,
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'layer_space.item_update',
      entityType: 'layer_space_item',
      entityId: itemId,
      detail: {
        name,
        status,
        refs,
        impact_confirmed: patch.impact_confirmed,
      },
      via,
    });
    await client.query('COMMIT');
    return toItemView(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archiveLayerItem(
  pool: Pool,
  itemId: string,
  impactConfirmed: boolean,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<void> {
  if (!actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires platform_admin role');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existingRes = await client.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS}
         FROM layer_space_items
        WHERE item_id = $1 AND status <> $2`,
      [itemId, ARCHIVED],
    );
    const item = existingRes.rows[0];
    if (!item) throw new AppError(404, `layer space item not found: ${itemId}`);
    const refs = await itemRefs(client, item.name);
    if (refs > 0 && !impactConfirmed) {
      throw new AppError(409, { active_package_refs: refs, impact_confirmed: false });
    }
    await client.query(
      `UPDATE layer_space_items SET status = $2, updated_at = now() WHERE item_id = $1`,
      [itemId, ARCHIVED],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'layer_space.item_archive',
      entityType: 'layer_space_item',
      entityId: itemId,
      detail: { refs, impact_confirmed: impactConfirmed },
      via,
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}