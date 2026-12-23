import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface PoolConfigView {
  capacity: number | null;
  target_platforms: string[];
  high_reuse_n: number | null;
  configured: boolean;
}

interface PoolConfigRow {
  capacity: number | null;
  target_platforms: unknown;
  high_reuse_n: number | null;
}

function toPlatforms(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

async function defaultCapacity(pool: Pool): Promise<number> {
  const result = await pool.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = 'pwc.default_capacity'`,
  );
  const raw = result.rows[0]?.value;
  return raw === undefined || raw === null ? 100 : Number(raw);
}

export async function getPoolConfig(pool: Pool, productSpaceId: string): Promise<PoolConfigView> {
  const result = await pool.query<PoolConfigRow>(
    `SELECT capacity, target_platforms, high_reuse_n
       FROM pwc_pool_configs
      WHERE product_space_id = $1`,
    [productSpaceId],
  );
  const row = result.rows[0];
  if (!row) {
    return {
      capacity: await defaultCapacity(pool),
      target_platforms: [],
      high_reuse_n: null,
      configured: false,
    };
  }
  return {
    capacity: row.capacity === null || row.capacity === undefined ? null : Number(row.capacity),
    target_platforms: toPlatforms(row.target_platforms),
    high_reuse_n: row.high_reuse_n === null || row.high_reuse_n === undefined ? null : Number(row.high_reuse_n),
    configured: true,
  };
}

export async function setPoolConfig(
  pool: Pool,
  productSpaceId: string,
  input: {
    capacity?: number | null | undefined;
    target_platforms: string[];
    high_reuse_n?: number | null | undefined;
  },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<PoolConfigView> {
  if (!actor.roles.includes('operations')) {
    throw new AppError(403, 'pool config requires operations role');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ps = await client.query<{ tenant_id: string }>(
      `SELECT tenant_id FROM product_spaces WHERE product_space_id = $1`,
      [productSpaceId],
    );
    if (ps.rows.length === 0) {
      throw new AppError(404, 'product space not found');
    }
    const capacity = input.capacity ?? null;
    const highReuseN = input.high_reuse_n ?? null;
    await client.query(
      `INSERT INTO pwc_pool_configs
         (product_space_id, capacity, target_platforms, high_reuse_n, updated_by, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, $5, now())
       ON CONFLICT (product_space_id) DO UPDATE
          SET capacity = EXCLUDED.capacity,
              target_platforms = EXCLUDED.target_platforms,
              high_reuse_n = EXCLUDED.high_reuse_n,
              updated_by = EXCLUDED.updated_by,
              updated_at = now()`,
      [productSpaceId, capacity, JSON.stringify(input.target_platforms), highReuseN, actor.id],
    );
    await appendAudit(client, {
      tenantId: ps.rows[0]!.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pwc.pool_config',
      entityType: 'pwc_pool_config',
      entityId: productSpaceId,
      detail: {
        capacity,
        target_platforms: input.target_platforms,
        high_reuse_n: highReuseN,
      },
      via,
    });
    await client.query('COMMIT');
    return await getPoolConfig(pool, productSpaceId);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function setTargetLanguages(
  pool: Pool,
  productSpaceId: string,
  languages: string[],
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ product_space_id: string; target_languages: string[] | null }> {
  if (!actor.roles.includes('operations')) {
    throw new AppError(403, 'operations role required');
  }
  const codes = languages
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (new Set(codes).size !== codes.length) {
    throw new AppError(422, 'invalid content language');
  }
  const target = codes.length > 0 ? codes : null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ps = await client.query<{ tenant_id: string }>(
      `SELECT tenant_id FROM product_spaces WHERE product_space_id = $1`,
      [productSpaceId],
    );
    if (ps.rows.length === 0) {
      throw new AppError(404, 'product space not found');
    }
    await client.query(
      `UPDATE product_spaces
          SET target_languages = $2::jsonb, updated_at = now()
        WHERE product_space_id = $1`,
      [productSpaceId, target === null ? null : JSON.stringify(target)],
    );
    await appendAudit(client, {
      tenantId: ps.rows[0]!.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'product_space.target_languages.set',
      entityType: 'product_space',
      entityId: productSpaceId,
      detail: { target_languages: target },
      via,
    });
    await client.query('COMMIT');
    return { product_space_id: productSpaceId, target_languages: target };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
