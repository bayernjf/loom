import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

const WEIGHT_KEYS_17 = [
  'goal', 'action', 'struct', 'intensity', 'rhythm', 'tone', 'emotion', 'style',
  'perspective', 'stage', 'title', 'hook', 'opening', 'mid1', 'mid2', 'mid3', 'ending',
] as const;
const SUM_TOLERANCE = 1e-9;

export function validateWeights17(weights: Record<string, unknown>): string[] {
  const violations: string[] = [];
  const unknown = Object.keys(weights).filter((key) => !(WEIGHT_KEYS_17 as readonly string[]).includes(key)).sort();
  if (unknown.length > 0) violations.push(`unknown_weight_keys:${unknown.join(',')}`);
  let total = 0;
  for (const [key, value] of Object.entries(weights)) {
    if (typeof value === 'number') total += value;
    if (typeof value !== 'number' || value < 0 || value > 1) {
      violations.push(`weight_out_of_range:${key}`);
    }
  }
  if (total > 1.0 + SUM_TOLERANCE) violations.push('weight_sum_exceeds_1');
  return violations;
}

export interface PcpView {
  pcp_id: string;
  tenant_id: string;
  product_space_id: string;
  platform: string;
  template_code: string | null;
  weights: Record<string, unknown>;
  status: string;
}

const PCP_COLUMNS = `pcp_id, tenant_id, product_space_id, platform, template_code, weights, status`;

function toPcpView(row: Record<string, unknown>): PcpView {
  return {
    pcp_id: String(row.pcp_id),
    tenant_id: String(row.tenant_id),
    product_space_id: String(row.product_space_id),
    platform: String(row.platform),
    template_code: (row.template_code as string | null) ?? null,
    weights: (row.weights as Record<string, unknown>) ?? {},
    status: String(row.status),
  };
}

export async function listPcps(pool: Pool, productSpaceId: string): Promise<PcpView[]> {
  const result = await pool.query(
    `SELECT ${PCP_COLUMNS} FROM pcp_weight_tables WHERE product_space_id = $1 ORDER BY platform`,
    [productSpaceId],
  );
  return result.rows.map(toPcpView);
}

export async function createPcp(
  pool: Pool,
  productSpaceId: string,
  input: { platform: string; template_code: string | null; weights: Record<string, unknown> | null },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<PcpView> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ps = await client.query(`SELECT tenant_id FROM product_spaces WHERE product_space_id = $1`, [productSpaceId]);
    if (ps.rowCount === 0) throw new AppError(404, `product space not found: ${productSpaceId}`);
    const tenantId = String(ps.rows[0]!.tenant_id);
    const existing = await client.query(
      `SELECT 1 FROM pcp_weight_tables
        WHERE product_space_id = $1 AND platform = $2 AND status = 'active'`,
      [productSpaceId, input.platform],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      throw new AppError(409, `active pcp exists: ${productSpaceId}/${input.platform}`);
    }
    let weights: Record<string, unknown>;
    let templateCode: string | null;
    if (input.weights !== null) {
      weights = input.weights;
      templateCode = null;
    } else {
      const template = await client.query(
        `SELECT code, weights FROM pcp_templates WHERE code = $1 AND status = 'active'`,
        [input.template_code],
      );
      if (template.rowCount === 0) {
        throw new AppError(404, `pcp template not found: ${input.template_code ?? 'None'}`);
      }
      templateCode = String(template.rows[0]!.code);
      weights = template.rows[0]!.weights as Record<string, unknown>;
    }
    const violations = validateWeights17(weights);
    if (violations.length > 0) throw new AppError(422, { violations });
    const pcpId = randomUUID();
    const inserted = await client.query(
      `INSERT INTO pcp_weight_tables
         (pcp_id, tenant_id, product_space_id, platform, template_code, weights, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'active', $7)
       RETURNING ${PCP_COLUMNS}`,
      [pcpId, tenantId, productSpaceId, input.platform, templateCode, JSON.stringify(weights), actor.id],
    );
    await appendAudit(client, {
      tenantId,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pcp.create',
      entityType: 'pcp_weight_table',
      entityId: pcpId,
      detail: { platform: input.platform, template_code: templateCode },
      via,
    });
    await client.query('COMMIT');
    return toPcpView(inserted.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updatePcp(
  pool: Pool,
  pcpId: string,
  weights: Record<string, unknown>,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<PcpView> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT ${PCP_COLUMNS} FROM pcp_weight_tables WHERE pcp_id = $1 FOR UPDATE`,
      [pcpId],
    );
    if (found.rowCount === 0) throw new AppError(404, `pcp not found: ${pcpId}`);
    const violations = validateWeights17(weights);
    if (violations.length > 0) throw new AppError(422, { violations });
    const before = (found.rows[0]!.weights as Record<string, unknown>) ?? {};
    const updated = await client.query(
      `UPDATE pcp_weight_tables
          SET weights = $2::jsonb, template_code = NULL, updated_at = now()
        WHERE pcp_id = $1
        RETURNING ${PCP_COLUMNS}`,
      [pcpId, JSON.stringify(weights)],
    );
    const row = updated.rows[0]!;
    const platform = String(row.platform);
    const productSpaceId = String(row.product_space_id);
    const tenantId = String(row.tenant_id);
    await appendAudit(client, {
      tenantId,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pcp.update',
      entityType: 'pcp_weight_table',
      entityId: pcpId,
      detail: { before, after: weights },
      via,
    });
    const thresholdResult = await client.query(
      `SELECT value FROM config_items WHERE key = 'package.reuse_threshold'`,
    );
    const thresholdRaw = thresholdResult.rows[0]?.value;
    const threshold = Math.trunc(Number(thresholdRaw ?? 20));
    const activePackages = await client.query<{
      package_id: string; kind: string; goal: string; usage_count: number;
    }>(
      `SELECT package_id, kind, goal, usage_count
         FROM packages
        WHERE product_space_id = $1 AND platform = $2 AND status = 'active'`,
      [productSpaceId, platform],
    );
    for (const pkg of activePackages.rows) {
      await appendAudit(client, {
        tenantId,
        actorId: actor.id,
        actorRoles: actor.roles,
        action: 'package.reuse_threshold_reached',
        entityType: 'package',
        entityId: pkg.package_id,
        detail: {
          trigger: 'pcp_update',
          kind: pkg.kind,
          platform,
          goal: pkg.goal,
          pcp_id: pcpId,
          usage_count: pkg.usage_count,
          threshold,
        },
        via,
      });
    }
    await client.query('COMMIT');
    return toPcpView(row);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
