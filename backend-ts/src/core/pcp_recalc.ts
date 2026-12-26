import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { validateWeights17 } from './pcp.js';
import { AppError } from '../errors.js';

export interface RecalcCandidateView {
  candidate_id: string;
  pcp_id: string;
  tenant_id: string;
  product_space_id: string;
  platform: string;
  source: string;
  proposed_weights: Record<string, unknown>;
  change_list: Array<Record<string, unknown>>;
  status: string;
  rejected_reason: string | null;
  created_by: string | null;
  created_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
}

const CANDIDATE_COLUMNS = `candidate_id, pcp_id, tenant_id, product_space_id, platform,
                            source, proposed_weights, change_list, status,
                            rejected_reason, created_by, created_at,
                            approved_by, approved_at`;

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return new Date(value as string | Date).toISOString().replace(/\.000Z$/, '+00:00').replace(/Z$/, '+00:00');
}

function toCandidateView(row: Record<string, unknown>): RecalcCandidateView {
  return {
    candidate_id: String(row.candidate_id),
    pcp_id: String(row.pcp_id),
    tenant_id: String(row.tenant_id),
    product_space_id: String(row.product_space_id),
    platform: String(row.platform),
    source: String(row.source),
    proposed_weights: (row.proposed_weights as Record<string, unknown>) ?? {},
    change_list: (row.change_list as Array<Record<string, unknown>>) ?? [],
    status: String(row.status),
    rejected_reason: (row.rejected_reason as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    created_at: iso(row.created_at),
    approved_by: (row.approved_by as string | null) ?? null,
    approved_at: iso(row.approved_at),
  };
}

export async function listRecalcCandidates(
  pool: Pool,
  status: string | null,
): Promise<RecalcCandidateView[]> {
  const params: unknown[] = [];
  let where = '';
  if (status !== null) {
    params.push(status);
    where = `WHERE status = $1`;
  }
  const result = await pool.query(
    `SELECT ${CANDIDATE_COLUMNS} FROM pcp_recalc_candidates ${where} ORDER BY created_at DESC`,
    params,
  );
  return result.rows.map(toCandidateView);
}

export async function createRecalcCandidate(
  pool: Pool,
  input: { pcp_id: string; proposed_weights: Record<string, unknown> },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<RecalcCandidateView> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const pcpResult = await client.query(
      `SELECT pcp_id, tenant_id, product_space_id, platform, weights, status
         FROM pcp_weight_tables WHERE pcp_id = $1 FOR UPDATE`,
      [input.pcp_id],
    );
    const pcp = pcpResult.rows[0];
    if (!pcp || String(pcp.status) !== 'active') {
      throw new AppError(404, `pcp not found or not active: ${input.pcp_id}`);
    }
    const violations = validateWeights17(input.proposed_weights);
    if (violations.length > 0) throw new AppError(422, { violations });
    const stepResult = await client.query(
      `SELECT value FROM config_items WHERE key = 'platform.recalc_step'`,
    );
    const step = Number(stepResult.rows[0]?.value ?? 0.05);
    const currentWeights = (pcp.weights as Record<string, unknown>) ?? {};
    const changes: Array<Record<string, unknown>> = [];
    for (const [key, newValue] of Object.entries(input.proposed_weights)) {
      const oldValue = currentWeights[key];
      if (oldValue === undefined || oldValue === null) continue;
      const oldNum = Number(oldValue);
      const newNum = Number(newValue);
      if (Math.abs(newNum - oldNum) > step + 1e-9) {
        throw new AppError(
          422,
          `recalc step exceeded: ${key}: |${oldValue}->${newValue}| > ${step} (use manual direct-edit PUT)`,
        );
      }
      if (Math.abs(newNum - oldNum) > 1e-9) {
        changes.push({ field: key, old: oldValue, new: newValue, reason: 'recalc candidate (manual)' });
      }
    }
    const pending = await client.query(
      `SELECT candidate_id FROM pcp_recalc_candidates WHERE pcp_id = $1 AND status = 'pending'`,
      [input.pcp_id],
    );
    if (pending.rowCount && pending.rowCount > 0) {
      throw new AppError(409, `pending candidate exists: ${pending.rows[0]!.candidate_id}`);
    }
    const candidateId = randomUUID();
    const inserted = await client.query(
      `INSERT INTO pcp_recalc_candidates
         (candidate_id, pcp_id, tenant_id, product_space_id, platform, source,
          proposed_weights, change_list, status, created_by)
       VALUES ($1, $2, $3, $4, $5, 'manual', $6::jsonb, $7::jsonb, 'pending', $8)
       RETURNING ${CANDIDATE_COLUMNS}`,
      [
        candidateId, input.pcp_id, pcp.tenant_id, pcp.product_space_id, pcp.platform,
        JSON.stringify(input.proposed_weights), JSON.stringify(changes), actor.id,
      ],
    );
    await appendAudit(client, {
      tenantId: String(pcp.tenant_id),
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pcp.recalc_candidate_created',
      entityType: 'pcp_recalc_candidate',
      entityId: candidateId,
      detail: { pcp_id: input.pcp_id, source: 'manual', changes: changes.length },
      via,
    });
    await client.query('COMMIT');
    return toCandidateView(inserted.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function approveRecalcCandidate(
  pool: Pool,
  candidateId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<RecalcCandidateView> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const candResult = await client.query(
      `SELECT ${CANDIDATE_COLUMNS} FROM pcp_recalc_candidates WHERE candidate_id = $1 FOR UPDATE`,
      [candidateId],
    );
    const cand = candResult.rows[0];
    if (!cand || String(cand.status) !== 'pending') {
      throw new AppError(404, `candidate not found or not pending: ${candidateId}`);
    }
    const pcpResult = await client.query(
      `SELECT pcp_id, tenant_id, weights, status FROM pcp_weight_tables WHERE pcp_id = $1 FOR UPDATE`,
      [cand.pcp_id],
    );
    const pcp = pcpResult.rows[0];
    if (!pcp || String(pcp.status) !== 'active') {
      throw new AppError(404, `pcp not found or not active: ${String(cand.pcp_id)}`);
    }
    const before = (pcp.weights as Record<string, unknown>) ?? {};
    const proposed = (cand.proposed_weights as Record<string, unknown>) ?? {};
    const changeList = (cand.change_list as Array<Record<string, unknown>>) ?? [];
    await client.query(
      `UPDATE pcp_weight_tables
          SET weights = $2::jsonb, template_code = NULL, updated_at = now()
        WHERE pcp_id = $1`,
      [cand.pcp_id, JSON.stringify(proposed)],
    );
    const updated = await client.query(
      `UPDATE pcp_recalc_candidates
          SET status = 'approved', approved_by = $2, approved_at = now()
        WHERE candidate_id = $1
        RETURNING ${CANDIDATE_COLUMNS}`,
      [candidateId, actor.id],
    );
    await appendAudit(client, {
      tenantId: String(pcp.tenant_id),
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pcp.recalc_applied',
      entityType: 'pcp_weight_table',
      entityId: String(pcp.pcp_id),
      detail: {
        candidate_id: candidateId,
        before,
        after: proposed,
        change_list: changeList,
      },
      via,
    });
    await appendAudit(client, {
      tenantId: String(pcp.tenant_id),
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pcp.recalc_approved',
      entityType: 'pcp_recalc_candidate',
      entityId: candidateId,
      detail: { pcp_id: String(pcp.pcp_id) },
      via,
    });
    await client.query('COMMIT');
    return toCandidateView(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function rejectRecalcCandidate(
  pool: Pool,
  candidateId: string,
  reason: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<RecalcCandidateView> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT tenant_id, status FROM pcp_recalc_candidates WHERE candidate_id = $1 FOR UPDATE`,
      [candidateId],
    );
    const cand = found.rows[0];
    if (!cand || String(cand.status) !== 'pending') {
      throw new AppError(404, `candidate not found or not pending: ${candidateId}`);
    }
    const updated = await client.query(
      `UPDATE pcp_recalc_candidates
          SET status = 'rejected', rejected_reason = $2, rejected_by = $3, rejected_at = now()
        WHERE candidate_id = $1
        RETURNING ${CANDIDATE_COLUMNS}`,
      [candidateId, reason, actor.id],
    );
    await appendAudit(client, {
      tenantId: String(cand.tenant_id),
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pcp.recalc_rejected',
      entityType: 'pcp_recalc_candidate',
      entityId: candidateId,
      detail: { reason },
      via,
    });
    await client.query('COMMIT');
    return toCandidateView(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
