import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export const PLANS = ['trial', 'basic', 'pro', 'enterprise', 'agency'] as const;
export const MONTHLY_TOKEN_QUOTA_BY_PLAN: Record<string, number> = {
  trial: 500_000,
  basic: 1_500_000,
  pro: 5_000_000,
  enterprise: 20_000_000,
  agency: 50_000_000,
};

export interface TenantRow {
  tenant_id: string;
  name: string | null;
  plan: string;
  status: string;
  monthly_token_quota: number | null;
  detail: Record<string, unknown>;
  created_at: Date | string | null;
}

export interface TenantView {
  tenant_id: string;
  name: string | null;
  plan: string;
  status: string;
  monthly_token_quota: number | null;
  detail: Record<string, unknown>;
  created_at: string | null;
}

export interface TenantOnboarding {
  intakes: number;
  product_spaces: number;
  first_modeling_started: boolean;
}

function isoWithOffset(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().replace('Z', '+00:00');
}

function requirePlatformAdmin(actor: Actor): void {
  if (!actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires one of roles: platform_admin');
  }
}

function assertValidPlan(plan: string): void {
  if (!PLANS.includes(plan as (typeof PLANS)[number])) {
    throw new AppError(422, `unknown plan '${plan}'; valid plans: ${PLANS.join(', ')}`);
  }
}

function toView(row: TenantRow): TenantView {
  return {
    tenant_id: row.tenant_id,
    name: row.name,
    plan: row.plan,
    status: row.status,
    monthly_token_quota: row.monthly_token_quota,
    detail: row.detail ?? {},
    created_at: isoWithOffset(row.created_at),
  };
}

async function fetchTenant(client: Pool | PoolClient, tenantId: string): Promise<TenantRow> {
  const result = await client.query<TenantRow>(
    `SELECT tenant_id, name, plan, status, monthly_token_quota, detail, created_at
       FROM tenants WHERE tenant_id = $1`,
    [tenantId],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, `tenant not found: ${tenantId}`);
  return row;
}

export async function onboardingProgress(
  client: Pool | PoolClient,
  tenantId: string,
): Promise<TenantOnboarding> {
  const result = await client.query<{ intakes: string; product_spaces: string }>(
    `SELECT
       (SELECT count(*) FROM product_intake_applications WHERE tenant_id = $1) AS intakes,
       (SELECT count(*) FROM product_spaces WHERE tenant_id = $1) AS product_spaces`,
    [tenantId],
  );
  const intakes = Number(result.rows[0]?.intakes ?? 0);
  const spaces = Number(result.rows[0]?.product_spaces ?? 0);
  return { intakes, product_spaces: spaces, first_modeling_started: spaces > 0 };
}

export async function listTenants(pool: Pool): Promise<TenantView[]> {
  const result = await pool.query<TenantRow>(
    `SELECT tenant_id, name, plan, status, monthly_token_quota, detail, created_at
       FROM tenants ORDER BY created_at, tenant_id`,
  );
  return result.rows.map(toView);
}

export async function getTenantDetail(
  pool: Pool,
  tenantId: string,
): Promise<TenantView & { onboarding: TenantOnboarding }> {
  const row = await fetchTenant(pool, tenantId);
  const onboarding = await onboardingProgress(pool, tenantId);
  return { ...toView(row), onboarding };
}

export async function getCustomerTenant(
  pool: Pool,
  tenantId: string,
): Promise<Pick<TenantView, 'tenant_id' | 'name' | 'plan' | 'status' | 'monthly_token_quota'> & { onboarding: TenantOnboarding }> {
  const row = await fetchTenant(pool, tenantId);
  const onboarding = await onboardingProgress(pool, tenantId);
  return {
    tenant_id: row.tenant_id,
    name: row.name,
    plan: row.plan,
    status: row.status,
    monthly_token_quota: row.monthly_token_quota,
    onboarding,
  };
}

export interface ProvisionTenantInput {
  tenant_id: string;
  name: string | null;
  plan: string;
  actor: Actor;
}

export async function provisionTenant(
  pool: Pool,
  input: ProvisionTenantInput,
  via: 'staff_token' | 'declared',
): Promise<TenantView> {
  requirePlatformAdmin(input.actor);
  assertValidPlan(input.plan);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT 1 FROM tenants WHERE tenant_id = $1 FOR UPDATE', [input.tenant_id]);
    if ((existing.rowCount ?? 0) > 0) {
      throw new AppError(409, `tenant already exists: ${input.tenant_id}`);
    }
    const status = input.plan === 'trial' ? 'trial' : 'active';
    const quota = MONTHLY_TOKEN_QUOTA_BY_PLAN[input.plan]!;
    await client.query(
      `INSERT INTO tenants
         (tenant_id, name, plan, status, monthly_token_quota, detail, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6, now())`,
      [input.tenant_id, input.name, input.plan, status, quota, input.actor.id],
    );
    await appendAudit(client, {
      tenantId: input.tenant_id,
      actorId: input.actor.id,
      actorRoles: input.actor.roles,
      action: 'tenant.provisioned',
      entityType: 'tenant',
      entityId: input.tenant_id,
      detail: { name: input.name, plan: input.plan, status },
      via,
    });
    const row = await fetchTenant(client, input.tenant_id);
    await client.query('COMMIT');
    return toView(row);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function changeTenantPlan(
  pool: Pool,
  tenantId: string,
  plan: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<TenantView> {
  requirePlatformAdmin(actor);
  assertValidPlan(plan);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query<{ plan: string; status: string }>(
      'SELECT plan, status FROM tenants WHERE tenant_id = $1 FOR UPDATE',
      [tenantId],
    );
    if (current.rows.length === 0) throw new AppError(404, `tenant not found: ${tenantId}`);
    const oldPlan = current.rows[0]!.plan;
    const status = current.rows[0]!.status;
    await client.query(
      `UPDATE tenants
          SET plan = $2, monthly_token_quota = $3, plan_changed_by = $4, plan_changed_at = now()
        WHERE tenant_id = $1`,
      [tenantId, plan, MONTHLY_TOKEN_QUOTA_BY_PLAN[plan]!, actor.id],
    );
    await appendAudit(client, {
      tenantId,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'tenant.plan_changed',
      entityType: 'tenant',
      entityId: tenantId,
      detail: { from: oldPlan, to: plan, status },
      via,
    });
    const row = await fetchTenant(client, tenantId);
    await client.query('COMMIT');
    return toView(row);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function setTenantLifecycle(
  pool: Pool,
  tenantId: string,
  action: 'pause' | 'resume',
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<TenantView> {
  requirePlatformAdmin(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query<{ status: string }>(
      'SELECT status FROM tenants WHERE tenant_id = $1 FOR UPDATE',
      [tenantId],
    );
    if (current.rows.length === 0) throw new AppError(404, `tenant not found: ${tenantId}`);
    const status = current.rows[0]!.status;
    if (action === 'pause') {
      if (status === 'paused') throw new AppError(409, 'tenant is already paused');
      await client.query(
        `UPDATE tenants SET status = 'paused', paused_by = $2, paused_at = now() WHERE tenant_id = $1`,
        [tenantId, actor.id],
      );
      await appendAudit(client, {
        tenantId,
        actorId: actor.id,
        actorRoles: actor.roles,
        action: 'tenant.paused',
        entityType: 'tenant',
        entityId: tenantId,
        detail: { from: status },
        via,
      });
    } else {
      if (status !== 'paused') throw new AppError(409, `tenant is not paused (status=${status})`);
      await client.query(
        `UPDATE tenants SET status = 'active', paused_by = NULL, paused_at = NULL WHERE tenant_id = $1`,
        [tenantId],
      );
      await appendAudit(client, {
        tenantId,
        actorId: actor.id,
        actorRoles: actor.roles,
        action: 'tenant.resumed',
        entityType: 'tenant',
        entityId: tenantId,
        via,
      });
    }
    const row = await fetchTenant(client, tenantId);
    await client.query('COMMIT');
    return toView(row);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function monthBounds(now = new Date()): { start: Date; end: Date; startIso: string; endIso: string } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end, startIso: start.toISOString().slice(0, 10), endIso: end.toISOString().slice(0, 10) };
}

export async function monthlyTokenUsage(pool: Pool, tenantId: string) {
  const tenant = await fetchTenant(pool, tenantId);
  const { start, end, startIso, endIso } = monthBounds();
  const result = await pool.query<{ runs: string; input_tokens: string; output_tokens: string }>(
    `SELECT count(*) AS runs,
            coalesce(sum(input_tokens), 0) AS input_tokens,
            coalesce(sum(output_tokens), 0) AS output_tokens
       FROM skill_runs
      WHERE tenant_id = $1 AND status = 'succeeded' AND created_at >= $2 AND created_at < $3`,
    [tenantId, start, end],
  );
  const row = result.rows[0]!;
  const runs = Number(row.runs);
  const inputTokens = Number(row.input_tokens);
  const outputTokens = Number(row.output_tokens);
  const used = inputTokens + outputTokens;
  const quota = tenant.monthly_token_quota;
  return {
    tenant_id: tenantId,
    period_start: startIso,
    period_end_excl: endIso,
    runs,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    used_tokens: used,
    monthly_token_quota: quota,
    over_quota: quota !== null && used > quota,
    usage_ratio: quota ? used / quota : null,
  };
}
