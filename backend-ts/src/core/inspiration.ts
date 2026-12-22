import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export type InspirationLayer = 'common' | 'product';

export interface InspirationCreateInput {
  tenant_id: string;
  layer: InspirationLayer;
  product_space_id: string | null;
  content: string;
  tags: string[];
  enabled: boolean;
  actor: Actor;
}

export interface InspirationUpdateInput {
  content?: string | null | undefined;
  tags?: string[] | null | undefined;
  enabled?: boolean | null | undefined;
}

export interface InspirationView {
  entry_id: string;
  tenant_id: string;
  layer: string;
  product_space_id: string | null;
  content: string;
  tags: string[];
  enabled: boolean;
  usage_count: number;
  created_at: string | null;
  updated_at: string | null;
}

interface InspirationRow {
  entry_id: string;
  tenant_id: string;
  layer: string;
  product_space_id: string | null;
  content: string;
  tags: unknown;
  enabled: boolean;
  usage_count: number;
  created_at: Date | string | null;
  updated_at: Date | string | null;
}

const INSPIRATION_LAYERS = ['common', 'product'] as const;
const COLUMNS = `entry_id, tenant_id, layer, product_space_id, content, tags,
                 enabled, usage_count, created_at, updated_at`;

function pyIso(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  const iso = new Date(value).toISOString();
  const dot = iso.indexOf('.');
  const base = iso.slice(0, dot);
  const millis = iso.slice(dot + 1, iso.length - 1);
  if (millis === '000') return `${base}+00:00`;
  return `${base}.${millis}000+00:00`;
}

function toView(row: InspirationRow): InspirationView {
  return {
    entry_id: row.entry_id,
    tenant_id: row.tenant_id,
    layer: row.layer,
    product_space_id: row.product_space_id ?? null,
    content: row.content,
    tags: Array.isArray(row.tags) ? row.tags.map((tag) => String(tag)) : [],
    enabled: Boolean(row.enabled),
    usage_count: Number(row.usage_count),
    created_at: pyIso(row.created_at),
    updated_at: pyIso(row.updated_at),
  };
}

function assertWriter(actor: Actor): void {
  if (!actor.roles.includes('operations') && !actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires one of roles: operations, platform_admin');
  }
}

function validateLayer(layer: string, productSpaceId: string | null): void {
  if (!(INSPIRATION_LAYERS as readonly string[]).includes(layer)) {
    throw new AppError(422, "layer must be one of ['common', 'product']");
  }
  if (layer === 'product' && !productSpaceId) {
    throw new AppError(422, 'product layer requires product_space_id');
  }
  if (layer === 'common' && productSpaceId) {
    throw new AppError(422, 'common layer must not set product_space_id');
  }
}

export async function listInspiration(
  pool: Pool,
  filters: {
    tenant_id: string;
    layer: string | null;
    product_space_id: string | null;
    enabled: boolean | null;
  },
): Promise<InspirationView[]> {
  const params: unknown[] = [filters.tenant_id];
  const where: string[] = ['tenant_id = $1'];
  if (filters.layer !== null) {
    params.push(filters.layer);
    where.push(`layer = $${params.length}`);
  }
  if (filters.product_space_id !== null) {
    params.push(filters.product_space_id);
    where.push(`product_space_id = $${params.length}`);
  }
  if (filters.enabled !== null) {
    params.push(filters.enabled);
    where.push(`enabled = $${params.length}`);
  }
  const result = await pool.query<InspirationRow>(
    `SELECT ${COLUMNS}
       FROM inspiration_entries
      WHERE ${where.join(' AND ')}
      ORDER BY created_at`,
    params,
  );
  return result.rows.map(toView);
}

export async function createInspiration(
  pool: Pool,
  input: InspirationCreateInput,
  via: 'staff_token' | 'declared',
): Promise<InspirationView> {
  assertWriter(input.actor);
  validateLayer(input.layer, input.product_space_id);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const entryId = randomUUID();
    const inserted = await client.query<InspirationRow>(
      `INSERT INTO inspiration_entries
         (entry_id, tenant_id, layer, product_space_id, content, tags, enabled, usage_count, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 0, now())
       RETURNING ${COLUMNS}`,
      [
        entryId,
        input.tenant_id,
        input.layer,
        input.product_space_id,
        input.content,
        JSON.stringify(input.tags),
        input.enabled,
      ],
    );
    await appendAudit(client, {
      tenantId: input.tenant_id,
      actorId: input.actor.id,
      actorRoles: input.actor.roles,
      action: 'inspiration.create',
      entityType: 'inspiration_entry',
      entityId: entryId,
      detail: { layer: input.layer, product_space_id: input.product_space_id },
      via,
    });
    await client.query('COMMIT');
    return toView(inserted.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateInspiration(
  pool: Pool,
  entryId: string,
  patch: InspirationUpdateInput,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<InspirationView> {
  assertWriter(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<InspirationRow>(
      `SELECT ${COLUMNS} FROM inspiration_entries WHERE entry_id = $1`,
      [entryId],
    );
    if (existing.rows.length === 0) {
      throw new AppError(404, 'inspiration entry not found');
    }
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [entryId];
    if (patch.content !== undefined && patch.content !== null) {
      params.push(patch.content);
      sets.push(`content = $${params.length}`);
    }
    if (patch.tags !== undefined && patch.tags !== null) {
      params.push(JSON.stringify(patch.tags));
      sets.push(`tags = $${params.length}::jsonb`);
    }
    if (patch.enabled !== undefined && patch.enabled !== null) {
      params.push(patch.enabled);
      sets.push(`enabled = $${params.length}`);
    }
    const updated = await client.query<InspirationRow>(
      `UPDATE inspiration_entries
          SET ${sets.join(', ')}
        WHERE entry_id = $1
       RETURNING ${COLUMNS}`,
      params,
    );
    const row = updated.rows[0]!;
    await appendAudit(client, {
      tenantId: row.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'inspiration.update',
      entityType: 'inspiration_entry',
      entityId: entryId,
      detail: {
        content: patch.content !== undefined && patch.content !== null,
        tags: patch.tags !== undefined && patch.tags !== null,
        enabled: patch.enabled ?? null,
      },
      via,
    });
    await client.query('COMMIT');
    return toView(row);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteInspiration(
  pool: Pool,
  entryId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ deleted: string }> {
  assertWriter(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ tenant_id: string }>(
      `SELECT tenant_id FROM inspiration_entries WHERE entry_id = $1`,
      [entryId],
    );
    if (existing.rows.length === 0) {
      throw new AppError(404, 'inspiration entry not found');
    }
    await client.query(`DELETE FROM inspiration_entries WHERE entry_id = $1`, [entryId]);
    await appendAudit(client, {
      tenantId: existing.rows[0]!.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'inspiration.delete',
      entityType: 'inspiration_entry',
      entityId: entryId,
      via,
    });
    await client.query('COMMIT');
    return { deleted: entryId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}