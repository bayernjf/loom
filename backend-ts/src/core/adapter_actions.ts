import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit } from './audit.js';
import type { CredentialVia } from './audit.js';

export interface AdapterActor { id: string; roles: string[] }

interface AdapterCandidateRow {
  candidate_id: string;
  pws_snapshot_id: string;
  platform: string;
  slot_type: string;
  slot_id: string | null;
  country: string | null;
  source: string;
  decision: string | null;
  reason: string;
  refs: unknown;
  missing: boolean;
  status: string;
  rejected_reason: string | null;
  created_by: string | null;
  created_at: Date | null;
  approved_by: string | null;
  approved_at: Date | null;
}

function iso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function view(row: AdapterCandidateRow) {
  return {
    candidate_id: row.candidate_id,
    pws_snapshot_id: row.pws_snapshot_id,
    platform: row.platform,
    slot_type: row.slot_type,
    slot_id: row.slot_id,
    country: row.country,
    source: row.source,
    decision: row.decision,
    reason: row.reason,
    refs: row.refs,
    missing: row.missing,
    status: row.status,
    rejected_reason: row.rejected_reason,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    approved_by: row.approved_by,
    approved_at: iso(row.approved_at),
  };
}

const SELECT_COLUMNS = `candidate_id, pws_snapshot_id, platform, slot_type, slot_id, country,
  source, decision, reason, refs, missing, status, rejected_reason,
  created_by, created_at, approved_by, approved_at`;

export async function approveAdapterCandidate(
  pool: Pool,
  candidateId: string,
  actor: AdapterActor,
  via: CredentialVia,
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query<AdapterCandidateRow>(
      `SELECT ${SELECT_COLUMNS} FROM platform_adapter_candidates WHERE candidate_id = $1 FOR UPDATE`,
      [candidateId],
    );
    const existing = current.rows[0];
    if (!existing || existing.status !== 'pending') {
      throw new AppError(404, `candidate not found or not pending: ${candidateId}`);
    }
    const updated = await client.query<AdapterCandidateRow>(
      `UPDATE platform_adapter_candidates
          SET status = 'approved', approved_by = $2, approved_at = now()
        WHERE candidate_id = $1
        RETURNING ${SELECT_COLUMNS}`,
      [candidateId, actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform', actorId: actor.id, actorRoles: actor.roles, via,
      action: 'platform_adapter.approved', entityType: 'platform_adapter_candidate',
      entityId: candidateId, detail: { decision: existing.decision, advisory_only: true },
    });
    await client.query('COMMIT');
    return view(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function rejectAdapterCandidate(
  pool: Pool,
  candidateId: string,
  reason: string,
  actor: AdapterActor,
  via: CredentialVia,
) {
  if (!reason.trim()) throw new AppError(422, 'reject reason is required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query<AdapterCandidateRow>(
      `SELECT ${SELECT_COLUMNS} FROM platform_adapter_candidates WHERE candidate_id = $1 FOR UPDATE`,
      [candidateId],
    );
    const existing = current.rows[0];
    if (!existing || existing.status !== 'pending') {
      throw new AppError(404, `candidate not found or not pending: ${candidateId}`);
    }
    const updated = await client.query<AdapterCandidateRow>(
      `UPDATE platform_adapter_candidates
          SET status = 'rejected', rejected_reason = $2, rejected_by = $3, rejected_at = now()
        WHERE candidate_id = $1
        RETURNING ${SELECT_COLUMNS}`,
      [candidateId, reason, actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform', actorId: actor.id, actorRoles: actor.roles, via,
      action: 'platform_adapter.rejected', entityType: 'platform_adapter_candidate',
      entityId: candidateId, detail: { reason },
    });
    await client.query('COMMIT');
    return view(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
