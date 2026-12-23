import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import { AppError } from '../errors.js';

type Actor = { id: string; roles: string[] };

const EDITABLE_STATES = new Set(['draft', 'pending_params', 'need_more_info']);

export async function patchIntakeProfile(
  pool: Pool,
  intakeId: string,
  caller: { actor: Actor; tenantId: string | null },
  profilePatch: Record<string, string>,
  via: 'client_key' | 'staff_token',
) {
  const found = await pool.query<{ intake_id: string; tenant_id: string; status: string; profile: Record<string, string>; category_pending_id: string | null }>(
    `SELECT intake_id, tenant_id, status, profile, category_pending_id
       FROM product_intake_applications WHERE intake_id = $1`,
    [intakeId],
  );
  const row = found.rows[0];
  if (!row || (caller.tenantId !== null && row.tenant_id !== caller.tenantId)) {
    throw new AppError(404, 'intake not found');
  }
  if (!EDITABLE_STATES.has(row.status)) {
    throw new AppError(409, `profile is not editable in state ${row.status}`);
  }
  const merged = { ...(row.profile ?? {}), ...profilePatch };
  await pool.query(
    'UPDATE product_intake_applications SET profile = $2::jsonb WHERE intake_id = $1',
    [intakeId, JSON.stringify(merged)],
  );
  await pool.query(
    `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
     VALUES ($1, $2, $3, NULL, 'intake.profile_update', 'product_intake_application', $4, $5::jsonb, now())`,
    [randomUUID(), row.tenant_id, caller.actor.id, intakeId,
      JSON.stringify({ fields: Object.keys(profilePatch).sort(), _actor_via: via })],
  );
  return {
    intake_id: row.intake_id,
    tenant_id: row.tenant_id,
    status: row.status,
    profile: merged,
    category_pending_id: row.category_pending_id,
  };
}

export async function setIntakeTargetLanguages(
  pool: Pool,
  intakeId: string,
  tenantId: string,
  languages: string[],
  actor: Actor,
  via: 'client_key' | 'staff_token',
) {
  const spaceRes = await pool.query<{
    product_space_id: string; tenant_id: string; intake_id: string; lifecycle: string;
    profile_snapshot: unknown; target_languages: unknown;
  }>(
    `SELECT product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot, target_languages
       FROM product_spaces WHERE intake_id = $1`,
    [intakeId],
  );
  const space = spaceRes.rows[0];
  if (!space || space.tenant_id !== tenantId) {
    throw new AppError(404, 'product space not created yet');
  }
  const codes = (languages ?? []).map((c) => c.trim()).filter((c) => c.length > 0);
  if (new Set(codes).size !== codes.length) {
    throw new AppError(422, 'target languages must be unique');
  }
  const activeRes = await pool.query<{ code: string }>(
    `SELECT code FROM content_languages WHERE status = 'active'`,
  );
  const active = new Set(activeRes.rows.map((r) => r.code));
  const unknown = [...new Set(codes.filter((c) => !active.has(c)))].sort();
  if (unknown.length > 0) {
    throw new AppError(422, `unknown/inactive language codes: ${unknown.join(', ')}`);
  }
  const stored = codes.length > 0 ? codes : null;
  await pool.query(
    `UPDATE product_spaces SET target_languages = $2::jsonb, updated_at = now()
      WHERE product_space_id = $1`,
    [space.product_space_id, stored === null ? null : JSON.stringify(stored)],
  );
  await pool.query(
    `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
     VALUES ($1, $2, $3, $4::jsonb, 'product_space.target_languages.set', 'product_space', $5, $6::jsonb, now())`,
    [randomUUID(), space.tenant_id, actor.id, JSON.stringify(actor.roles), space.product_space_id,
      JSON.stringify({ target_languages: stored, channel: 'customer_intake', _actor_via: via })],
  );
  return {
    product_space_id: space.product_space_id,
    tenant_id: space.tenant_id,
    intake_id: space.intake_id,
    lifecycle: space.lifecycle,
    profile_snapshot: space.profile_snapshot,
    target_languages: stored,
  };
}
