import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

const PACKAGE_KINDS = new Set(['csp', 'cstp', 'cep']);
const KIND_PAYLOAD_KEYS: Record<string, readonly string[]> = {
  csp: ['goal', 'stage', 'angle', 'intensity', 'cta', 'emotion'],
  cstp: ['struct'],
  cep: ['tone', 'perspective', 'explicit', 'soften'],
};

export interface PackageView {
  package_id: string;
  kind: string;
  tenant_id: string;
  product_space_id: string;
  platform: string;
  goal: string;
  payload: unknown;
  conf: number | null;
  gate: string;
  status: string;
  usage_count: number;
}

export interface ReusePendingView {
  package_id: string;
  kind: string;
  tenant_id: string;
  product_space_id: string;
  platform: string;
  goal: string;
  usage_count: number;
  threshold: number;
}

interface PackageRow {
  package_id: string;
  kind: string;
  tenant_id: string;
  product_space_id: string;
  platform: string;
  goal: string;
  payload: unknown;
  conf: number | null;
  gate: string;
  status: string;
  usage_count: number;
}

const COLUMNS = `package_id, kind, tenant_id, product_space_id, platform, goal,
                 payload, conf, gate, status, usage_count`;

function toView(row: PackageRow): PackageView {
  return {
    package_id: row.package_id,
    kind: row.kind,
    tenant_id: row.tenant_id,
    product_space_id: row.product_space_id,
    platform: row.platform,
    goal: row.goal,
    payload: row.payload,
    conf: row.conf === null || row.conf === undefined ? null : Number(row.conf),
    gate: row.gate,
    status: row.status,
    usage_count: Number(row.usage_count),
  };
}

function assertOps(actor: Actor): void {
  if (!actor.roles.includes('operations')) {
    throw new AppError(403, 'requires operations role');
  }
}

function validatePayload(kind: string, payload: Record<string, unknown>): void {
  const keys = KIND_PAYLOAD_KEYS[kind] ?? [];
  const missing = keys.filter((key) => !(key in payload));
  const unknown = Object.keys(payload)
    .filter((key) => !keys.includes(key))
    .sort();
  const violations: string[] = [];
  if (missing.length > 0) violations.push(`missing_payload_keys:${missing.join(',')}`);
  if (unknown.length > 0) violations.push(`unknown_payload_keys:${unknown.join(',')}`);
  if (violations.length > 0) {
    throw new AppError(422, { violations });
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === '23505'
  );
}

export async function listPackages(
  pool: Pool,
  productSpaceId: string,
  filters: { platform: string | null; goal: string | null; status: string | null },
): Promise<PackageView[]> {
  const where = ['product_space_id = $1'];
  const params: unknown[] = [productSpaceId];
  if (filters.platform) {
    params.push(filters.platform);
    where.push(`platform = $${params.length}`);
  }
  if (filters.goal) {
    params.push(filters.goal);
    where.push(`goal = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  const result = await pool.query<PackageRow>(
    `SELECT ${COLUMNS} FROM packages WHERE ${where.join(' AND ')} ORDER BY kind`,
    params,
  );
  return result.rows.map(toView);
}

export async function createPackage(
  pool: Pool,
  productSpaceId: string,
  item: {
    kind: string;
    platform: string;
    goal: string;
    payload: Record<string, unknown>;
    conf?: number | null | undefined;
  },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<PackageView> {
  assertOps(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ps = await client.query<{ tenant_id: string }>(
      `SELECT tenant_id FROM product_spaces WHERE product_space_id = $1`,
      [productSpaceId],
    );
    if (ps.rows.length === 0) {
      throw new AppError(404, `product space not found: ${productSpaceId}`);
    }
    if (!PACKAGE_KINDS.has(item.kind)) {
      throw new AppError(422, { violations: [`unknown_kind:${item.kind}`] });
    }
    const goal = await client.query<{ status: string }>(
      `SELECT status FROM content_goals WHERE code = $1`,
      [item.goal],
    );
    if (goal.rows.length === 0 || goal.rows[0]!.status !== 'active') {
      throw new AppError(404, `goal not found or archived: ${item.goal}`);
    }
    validatePayload(item.kind, item.payload);
    const existing = await client.query<{ package_id: string }>(
      `SELECT package_id FROM packages
        WHERE product_space_id = $1 AND platform = $2 AND goal = $3
          AND kind = $4 AND status = 'active'`,
      [productSpaceId, item.platform, item.goal, item.kind],
    );
    if (existing.rows.length > 0) {
      throw new AppError(
        409,
        `active package exists for triple: ${productSpaceId}/${item.platform}/${item.goal}/${item.kind}`,
      );
    }
    const inserted = await client.query<PackageRow>(
      `INSERT INTO packages
         (package_id, kind, tenant_id, product_space_id, platform, goal,
          payload, conf, gate, status, usage_count, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'approved', 'active', 0, $9, now())
       RETURNING ${COLUMNS}`,
      [
        randomUUID(),
        item.kind,
        ps.rows[0]!.tenant_id,
        productSpaceId,
        item.platform,
        item.goal,
        JSON.stringify(item.payload),
        item.conf ?? null,
        actor.id,
      ],
    );
    const row = inserted.rows[0]!;
    await appendAudit(client, {
      tenantId: row.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'package.create',
      entityType: 'package',
      entityId: row.package_id,
      detail: { kind: item.kind, platform: item.platform, goal: item.goal },
      via,
    });
    await client.query('COMMIT');
    return toView(row);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (isUniqueViolation(error)) {
      throw new AppError(
        409,
        `active package exists for triple (concurrent insert): ${(error as Error).message}`,
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function updatePackage(
  pool: Pool,
  packageId: string,
  input: { payload: Record<string, unknown>; conf?: number | null | undefined },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<PackageView> {
  assertOps(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<PackageRow>(
      `SELECT ${COLUMNS} FROM packages WHERE package_id = $1 FOR UPDATE`,
      [packageId],
    );
    const row = existing.rows[0];
    if (!row) throw new AppError(404, `package not found: ${packageId}`);
    validatePayload(row.kind, input.payload);
    const updated = await client.query<PackageRow>(
      `UPDATE packages
          SET payload = $2::jsonb, conf = $3, updated_at = now()
        WHERE package_id = $1
       RETURNING ${COLUMNS}`,
      [packageId, JSON.stringify(input.payload), input.conf ?? null],
    );
    const next = updated.rows[0]!;
    await appendAudit(client, {
      tenantId: row.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'package.update',
      entityType: 'package',
      entityId: packageId,
      detail: { kind: row.kind },
      via,
    });
    if (Number(row.usage_count) !== 0) {
      await client.query(`UPDATE packages SET usage_count = 0 WHERE package_id = $1`, [packageId]);
      await appendAudit(client, {
        tenantId: row.tenant_id,
        actorId: actor.id,
        actorRoles: actor.roles,
        action: 'package.reuse_reset',
        entityType: 'package',
        entityId: packageId,
        detail: { kind: row.kind },
        via,
      });
      next.usage_count = 0;
    }
    await client.query('COMMIT');
    return toView(next);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (isUniqueViolation(error)) {
      throw new AppError(
        409,
        `active package exists for triple (concurrent update): ${(error as Error).message}`,
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function archivePackage(
  pool: Pool,
  packageId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<void> {
  assertOps(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<PackageRow>(
      `SELECT ${COLUMNS} FROM packages WHERE package_id = $1 FOR UPDATE`,
      [packageId],
    );
    const row = existing.rows[0];
    if (!row) throw new AppError(404, `package not found: ${packageId}`);
    await client.query(
      `UPDATE packages SET status = 'archived', updated_at = now() WHERE package_id = $1`,
      [packageId],
    );
    await appendAudit(client, {
      tenantId: row.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'package.archive',
      entityType: 'package',
      entityId: packageId,
      detail: { kind: row.kind },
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

export async function listReusePending(pool: Pool): Promise<ReusePendingView[]> {
  const config = await pool.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = 'package.reuse_threshold'`,
  );
  const threshold = Number(config.rows[0]?.value ?? 20);
  const result = await pool.query<PackageRow>(
    `SELECT ${COLUMNS}
       FROM packages
      WHERE status = 'active'
      ORDER BY product_space_id, platform, goal, kind`,
  );
  return result.rows
    .filter((row) => Number(row.usage_count) >= threshold)
    .sort((a, b) => {
      const left = `${a.product_space_id}/${a.platform}/${a.goal}/${a.kind}`;
      const right = `${b.product_space_id}/${b.platform}/${b.goal}/${b.kind}`;
      return left < right ? -1 : left > right ? 1 : 0;
    })
    .map((row) => ({
      package_id: row.package_id,
      kind: row.kind,
      tenant_id: row.tenant_id,
      product_space_id: row.product_space_id,
      platform: row.platform,
      goal: row.goal,
      usage_count: Number(row.usage_count),
      threshold,
    }));
}
