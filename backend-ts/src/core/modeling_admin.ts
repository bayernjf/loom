import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface SignalWeightView {
  signal: string;
  signal_name: string;
  enabled: boolean;
  weight: number;
  scoring_method: string | null;
}

export interface SignalWeightInput {
  signal: string;
  signal_name: string;
  enabled: boolean;
  weight: number;
  scoring_method?: string | null | undefined;
}

export interface CategoryView {
  category_id: string;
  name: string;
  parent_id: string | null;
  status: string;
  merged_into: string | null;
  product_count: number;
}

interface CategoryRow {
  category_id: string;
  name: string;
  parent_id: string | null;
  status: string;
  merged_into: string | null;
  product_count: number;
}

function requireOperations(actor: Actor): void {
  if (!actor.roles.includes('operations')) {
    throw new AppError(403, 'requires one of roles: operations');
  }
}

function requireDictionaryAdmin(actor: Actor): void {
  if (!actor.roles.includes('dictionary_admin')) {
    throw new AppError(403, 'requires one of roles: dictionary_admin');
  }
}

function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

function pyFloat(value: number): string {
  const fixed = value.toFixed(4).replace(/0+$/, '');
  return fixed.endsWith('.') ? `${fixed}0` : fixed;
}

function pyList(values: string[]): string {
  return `[${values.map((value) => `'${value}'`).join(', ')}]`;
}

export async function listSignalWeights(pool: Pool): Promise<SignalWeightView[]> {
  const result = await pool.query<SignalWeightView>(
    `SELECT signal, signal_name, enabled, weight, scoring_method
       FROM c1_signal_weights
      ORDER BY signal`,
  );
  return result.rows.map((row) => ({
    signal: row.signal,
    signal_name: row.signal_name,
    enabled: Boolean(row.enabled),
    weight: Number(row.weight),
    scoring_method: row.scoring_method ?? null,
  }));
}

export async function replaceSignalWeights(
  pool: Pool,
  rows: SignalWeightInput[],
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ updated: string[] }> {
  requireOperations(actor);
  const enabledRows = rows.filter((row) => row.enabled);
  const enabledSum = enabledRows.reduce((sum, row) => sum + Number(row.weight), 0);
  const rounded = round4(enabledSum);
  if (rounded !== 1.0) {
    const shown = enabledRows.length === 0 ? '0' : pyFloat(rounded);
    throw new AppError(
      422,
      `enabled signal weights must sum to 1.0 exactly, got ${shown}`,
    );
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const item of rows) {
      await client.query(
        `INSERT INTO c1_signal_weights (signal, signal_name, enabled, weight, scoring_method)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (signal) DO UPDATE
            SET signal_name = EXCLUDED.signal_name,
                enabled = EXCLUDED.enabled,
                weight = EXCLUDED.weight,
                scoring_method = EXCLUDED.scoring_method`,
        [
          item.signal,
          item.signal_name,
          item.enabled,
          item.weight,
          item.scoring_method ?? null,
        ],
      );
    }
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'c1.signal_weights_update',
      entityType: 'c1_signal_weights',
      entityId: '_',
      detail: { rows: rows.map((row) => row.signal), enabled_sum: rounded },
      via,
    });
    await client.query('COMMIT');
    return { updated: rows.map((row) => row.signal) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listCategories(pool: Pool): Promise<CategoryView[]> {
  const result = await pool.query<CategoryRow>(
    `SELECT category_id, name, parent_id, status, merged_into, product_count
       FROM g1_categories
      ORDER BY created_at`,
  );
  return result.rows.map((row) => ({
    category_id: row.category_id,
    name: row.name,
    parent_id: row.parent_id ?? null,
    status: row.status,
    merged_into: row.merged_into ?? null,
    product_count: Number(row.product_count),
  }));
}

export async function createCategory(
  pool: Pool,
  input: { name: string; parent_id?: string | null | undefined },
  actor: Actor,
): Promise<{ category_id: string }> {
  requireDictionaryAdmin(actor);
  const parentId = input.parent_id ?? null;
  if (parentId) {
    const parent = await pool.query(
      `SELECT category_id FROM g1_categories WHERE category_id = $1`,
      [parentId],
    );
    if (parent.rows.length === 0) {
      throw new AppError(422, parentId);
    }
  }
  const categoryId = randomUUID();
  await pool.query(
    `INSERT INTO g1_categories
       (category_id, parent_id, name, status, merged_into, product_count, created_at)
     VALUES ($1, $2, $3, 'draft', NULL, 0, now())`,
    [categoryId, parentId, input.name],
  );
  return { category_id: categoryId };
}

export async function upsertCategoryTemplate(
  pool: Pool,
  categoryId: string,
  input: { field_list: string[]; status: string },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ category_id: string; status: string; fields: number }> {
  requireDictionaryAdmin(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const category = await client.query(
      `SELECT category_id FROM g1_categories WHERE category_id = $1`,
      [categoryId],
    );
    if (category.rows.length === 0) {
      throw new AppError(404, 'category not found');
    }
    const fids = Array.from(new Set(input.field_list));
    for (const fid of fids) {
      if (!fid || fid === '-') {
        throw new AppError(
          422,
          `illegal fid '${fid}': every field must carry a real G2 fid`,
        );
      }
    }
    const active = await client.query<{ fid: string }>(
      `SELECT fid FROM g2_fields WHERE status = 'active'`,
    );
    const activeSet = new Set(active.rows.map((row) => row.fid));
    const unknown = fids.filter((fid) => !activeSet.has(fid));
    if (unknown.length > 0) {
      throw new AppError(
        422,
        `fids not found among active G2 fields: ${pyList(unknown)}`,
      );
    }
    if (input.status !== 'draft' && input.status !== 'approved') {
      throw new AppError(
        422,
        `template status must be draft/approved, got ${input.status}`,
      );
    }
    await client.query(
      `INSERT INTO g1_category_templates (category_id, field_list, status, updated_at)
       VALUES ($1, $2::jsonb, $3, now())
       ON CONFLICT (category_id) DO UPDATE
          SET field_list = EXCLUDED.field_list,
              status = EXCLUDED.status,
              updated_at = now()`,
      [categoryId, JSON.stringify(fids), input.status],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'c1.template_upsert',
      entityType: 'g1_category_templates',
      entityId: categoryId,
      detail: { status: input.status, fields: fids.length },
      via,
    });
    await client.query('COMMIT');
    return { category_id: categoryId, status: input.status, fields: fids.length };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
