import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';

type Actor = { id: string; roles: string[] };

const EDITABLE_STATES = new Set(['draft', 'pending_params', 'need_more_info']);

const TERMINAL_STATES = new Set(['stored', 'rejected', 'archived']);

interface TransitionRule {
  event: string;
  target: string;
  requires_role?: string;
}

const INTAKE_TRANSITIONS: Record<string, TransitionRule[]> = {
  draft: [{ event: 'submit', target: 'ai_recognizing' }],
  ai_recognizing: [
    { event: 'wf01_confirm', target: 'pending_confirm' },
    { event: 'wf01_missing_params', target: 'pending_params' },
    { event: 'wf01_quota', target: 'pending_quota' },
    { event: 'wf01_cold_start', target: 'category_creating' },
  ],
  pending_confirm: [
    { event: 'ops_confirm', target: 'submitted', requires_role: 'operations' },
    { event: 'auto_confirm', target: 'submitted' },
    { event: 'to_cold_start', target: 'category_creating', requires_role: 'operations' },
  ],
  pending_params: [
    { event: 'params_completed', target: 'submitted' },
    { event: 'reject', target: 'rejected', requires_role: 'operations' },
  ],
  pending_quota: [{ event: 'quota_confirmed', target: 'submitted' }],
  submitted: [{ event: 'send_review', target: 'in_review' }],
  in_review: [
    { event: 'review_need_info', target: 'need_more_info' },
    { event: 'review_approve', target: 'approved' },
    { event: 'review_reject', target: 'rejected' },
  ],
  need_more_info: [{ event: 'resubmit', target: 'submitted' }],
  approved: [{ event: 'start_modeling', target: 'modeling' }],
  modeling: [
    { event: 'model_stored', target: 'stored' },
    { event: 'model_failed', target: 'store_failed' },
  ],
  store_failed: [
    { event: 'failed_to_info', target: 'need_more_info' },
    { event: 'failed_reject', target: 'rejected' },
  ],
  category_creating: [
    { event: 'b2_approved', target: 'pending_params', requires_role: 'operations' },
    { event: 'b2_parent_fallback', target: 'pending_params', requires_role: 'operations' },
    { event: 'b2_rejected', target: 'need_more_info', requires_role: 'operations' },
  ],
};

function intakeTransition(status: string, event: string, roles: string[]): string {
  if (TERMINAL_STATES.has(status)) {
    throw new AppError(409, `${status} is terminal and accepts no events`);
  }
  for (const rule of INTAKE_TRANSITIONS[status] ?? []) {
    if (rule.event !== event) continue;
    if (rule.requires_role && !roles.includes(rule.requires_role)) {
      throw new AppError(403, `event ${event} requires role ${rule.requires_role}`);
    }
    return rule.target;
  }
  throw new AppError(409, `event ${event} is not valid in state ${status}`);
}

export async function applyIntakeEvent(
  pool: Pool,
  intakeId: string,
  input: {
    event: string;
    category_pending_id?: string | null | undefined;
    actor: Actor;
    via: CredentialVia;
  },
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{
      intake_id: string;
      tenant_id: string;
      status: string;
      profile: Record<string, string>;
      category_pending_id: string | null;
    }>(
      `SELECT intake_id, tenant_id, status, profile, category_pending_id
         FROM product_intake_applications WHERE intake_id = $1 FOR UPDATE`,
      [intakeId],
    );
    const intake = found.rows[0];
    if (!intake) throw new AppError(404, 'intake not found');
    if (input.event === 'submit') {
      const requiredRes = await client.query<{ fid: string }>(
        `SELECT fid FROM g2_fields WHERE cat = 'common' AND status = 'active' ORDER BY fid`,
      );
      const profile = intake.profile ?? {};
      const missing = requiredRes.rows
        .map((row) => row.fid)
        .filter((fid) => !profile[fid]);
      if (missing.length) {
        throw new AppError(422, { missing_fids: missing });
      }
      const rawUsage = profile.f_content_usage;
      if (rawUsage !== undefined && rawUsage !== null && String(rawUsage).trim()) {
        const code = String(rawUsage).trim();
        const goals = await client.query<{ code: string }>(
          `SELECT code FROM content_goals WHERE status = 'active'`,
        );
        if (!goals.rows.some((row) => row.code === code)) {
          throw new AppError(
            422,
            `content usage '${code}' is not an active contentGoals code (Q25)`,
          );
        }
      }
    }
    const oldStatus = intake.status;
    const newStatus = intakeTransition(oldStatus, input.event, input.actor.roles);
    let categoryPendingId = intake.category_pending_id;
    if (input.event === 'wf01_cold_start' && input.category_pending_id) {
      categoryPendingId = input.category_pending_id;
    }
    await client.query(
      `UPDATE product_intake_applications
          SET status = $2, category_pending_id = $3
        WHERE intake_id = $1`,
      [intakeId, newStatus, categoryPendingId],
    );
    let spaceCreated = false;
    if (input.event === 'start_modeling') {
      const record = await client.query<{ industry: string }>(
        `SELECT industry FROM c1_records WHERE intake_id = $1
          ORDER BY created_at DESC LIMIT 1`,
        [intakeId],
      );
      let industryTag: string | null = null;
      let sensitiveIndustry = false;
      if (record.rows[0]) {
        industryTag = record.rows[0].industry;
        const threshold = await client.query<{ sensitive: boolean }>(
          `SELECT sensitive FROM c1_industry_thresholds WHERE industry = $1`,
          [industryTag],
        );
        sensitiveIndustry = threshold.rows[0]?.sensitive === true;
      }
      await client.query(
        `INSERT INTO product_spaces
           (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot,
            industry_tag, sensitive_industry)
         VALUES ($1, $2, $3, 'modeling', $4::jsonb, $5, $6)`,
        [
          randomUUID(),
          intake.tenant_id,
          intakeId,
          JSON.stringify(intake.profile ?? {}),
          industryTag,
          sensitiveIndustry,
        ],
      );
      spaceCreated = true;
    }
    await appendAudit(client, {
      tenantId: intake.tenant_id,
      actorId: input.actor.id,
      actorRoles: input.actor.roles,
      action: `intake.${input.event}`,
      entityType: 'product_intake_application',
      entityId: intakeId,
      detail: { from: oldStatus, to: newStatus, space_created: spaceCreated },
      via: input.via,
    });
    await client.query('COMMIT');
    return {
      intake_id: intake.intake_id,
      tenant_id: intake.tenant_id,
      status: newStatus,
      profile: intake.profile,
      category_pending_id: categoryPendingId,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function opsDecideIntake(
  pool: Pool,
  intakeId: string,
  body: {
    decision: string;
    category_id?: string | null | undefined;
    category_pending_id?: string | null | undefined;
  },
  actor: Actor,
  via: CredentialVia,
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{
      intake_id: string;
      tenant_id: string;
      status: string;
      category_pending_id: string | null;
    }>(
      `SELECT intake_id, tenant_id, status, category_pending_id
         FROM product_intake_applications WHERE intake_id = $1 FOR UPDATE`,
      [intakeId],
    );
    const intake = found.rows[0];
    if (!intake) throw new AppError(404, 'intake not found');
    if (intake.status !== 'pending_confirm') {
      throw new AppError(422, 'ops decision only allowed in pending_confirm');
    }
    const todoRes = await client.query<{
      todo_id: string;
      todo_type: string;
      entity_id: string;
      status: string;
      due_at: Date;
      escalated_at: Date | null;
    }>(
      `SELECT todo_id, todo_type, entity_id, status, due_at, escalated_at
         FROM ops_todos
        WHERE entity_id = $1 AND todo_type = 'ops_assist_category'
          AND status IN ('open', 'escalated')
        ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [intakeId],
    );
    const todo = todoRes.rows[0];
    if (!todo) throw new AppError(409, 'no open ops_assist todo');
    const recordRes = await client.query<{
      record_id: string;
      top_candidates: unknown;
    }>(
      `SELECT record_id, top_candidates FROM c1_records
        WHERE intake_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [intakeId],
    );
    const record = recordRes.rows[0] ?? null;
    const now = new Date();
    let nextStatus: string;
    let todoStatus: string;
    let resolution: string;
    if (body.decision === 'select') {
      const categoryId = body.category_id ?? '';
      if (!categoryId) {
        throw new AppError(422, 'select decision requires category_id');
      }
      const valid = new Set<string>();
      if (record && Array.isArray(record.top_candidates)) {
        for (const candidate of record.top_candidates) {
          if (
            candidate
            && typeof candidate === 'object'
            && typeof (candidate as { category_id?: unknown }).category_id === 'string'
          ) {
            valid.add((candidate as { category_id: string }).category_id);
          }
        }
      }
      if (!valid.has(categoryId)) {
        throw new AppError(422, 'category_id must be one of the AI top candidates');
      }
      nextStatus = intakeTransition(intake.status, 'ops_confirm', actor.roles);
      if (record) {
        await client.query(
          'UPDATE c1_records SET selected_category_id = $2 WHERE record_id = $1',
          [record.record_id, categoryId],
        );
      }
      todoStatus = 'resolved';
      resolution = 'selected';
    } else if (body.decision === 'reject_all') {
      const pendingId = body.category_pending_id ?? '';
      if (!pendingId) {
        throw new AppError(422, 'reject_all requires a B2 category_pending_id');
      }
      await client.query(
        'UPDATE product_intake_applications SET category_pending_id = $2 WHERE intake_id = $1',
        [intakeId, pendingId],
      );
      nextStatus = intakeTransition(intake.status, 'to_cold_start', actor.roles);
      todoStatus = 'cancelled';
      resolution = 'reject_all_to_cold_start';
    } else {
      throw new AppError(422, `unknown decision '${body.decision}'`);
    }
    await client.query(
      'UPDATE product_intake_applications SET status = $2 WHERE intake_id = $1',
      [intakeId, nextStatus],
    );
    await client.query(
      `UPDATE ops_todos
          SET status = $2, resolution = $3, resolved_at = $4
        WHERE todo_id = $1`,
      [todo.todo_id, todoStatus, resolution, now],
    );
    await appendAudit(client, {
      tenantId: intake.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: `c1.ops_${body.decision}`,
      entityType: 'product_intake_application',
      entityId: intakeId,
      detail: { to: nextStatus, category_id: body.category_id ?? null },
      via,
    });
    await client.query('COMMIT');
    return {
      todo_id: todo.todo_id,
      todo_type: todo.todo_type,
      entity_id: todo.entity_id,
      status: todoStatus,
      due_at: new Date(todo.due_at).toISOString(),
      escalated_at: todo.escalated_at ? new Date(todo.escalated_at).toISOString() : null,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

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

export async function createIntake(
  pool: Pool,
  input: { tenant_id: string; profile?: Record<string, string> | undefined },
  caller: { actor: Actor; tenantId: string | null },
  via: 'client_key' | 'staff_token',
) {
  if (caller.tenantId !== null && input.tenant_id !== caller.tenantId) {
    throw new AppError(401, 'valid client access token for this tenant required (self-declared actor is not identity)');
  }
  const tenantRes = await pool.query<{ tenant_id: string; status: string }>(
    `SELECT tenant_id, status FROM tenants WHERE tenant_id = $1`, [input.tenant_id],
  );
  const tenant = tenantRes.rows[0];
  if (!tenant) throw new AppError(404, `tenant not found: ${input.tenant_id}`);
  if (tenant.status === 'paused') throw new AppError(409, `tenant is paused: ${input.tenant_id}`);
  const intakeId = randomUUID();
  const profile = input.profile ?? {};
  await pool.query(
    `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
     VALUES ($1, $2, 'draft', $3::jsonb)`,
    [intakeId, input.tenant_id, JSON.stringify(profile)],
  );
  await pool.query(
    `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
     VALUES ($1, $2, NULL, NULL, 'intake.create', 'product_intake_application', $3, $4::jsonb, now())`,
    [randomUUID(), input.tenant_id, intakeId, JSON.stringify({ _actor_via: via })],
  );
  return {
    intake_id: intakeId,
    tenant_id: input.tenant_id,
    status: 'draft',
    profile,
    category_pending_id: null,
  };
}
