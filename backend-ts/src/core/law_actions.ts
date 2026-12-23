import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';

export async function approveCcrDowngrades(
  pool: Pool,
  ccrId: string,
  actor: { id: string; roles: string[] },
  via: CredentialVia,
) {
  if (!actor.roles.includes('internal_compliance')) {
    throw new AppError(403, 'requires internal_compliance role');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query<{
      ccr_id: string;
      tenant_id: string;
      pws_id: string;
      product_space_id: string;
      country: string | null;
      status: string;
      block_required: boolean;
      hits: unknown;
      decided_by: string | null;
      decided_at: Date | null;
      created_at: Date | null;
    }>(
      `SELECT ccr_id, tenant_id, pws_id, product_space_id, country, status,
              block_required, hits, decided_by, decided_at, created_at
         FROM ccr_reports WHERE ccr_id = $1 FOR UPDATE`,
      [ccrId],
    );
    const report = current.rows[0];
    if (!report) throw new AppError(404, 'ccr report not found');
    if (report.status !== 'downgrade_pending') {
      throw new AppError(409, `report ${ccrId} is ${report.status}, nothing to approve`);
    }
    const hits =
      report.hits && typeof report.hits === 'object' && !Array.isArray(report.hits)
        ? (report.hits as Record<string, unknown>)
        : {};
    const suggestions = Array.isArray(hits.downgrades) ? hits.downgrades : [];
    await client.query(
      `UPDATE ccr_reports
          SET status = 'approved', decided_by = $2, decided_at = now()
        WHERE ccr_id = $1`,
      [ccrId, actor.id],
    );
    await appendAudit(client, {
      tenantId: report.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'ccr.downgrade_approved',
      entityType: 'ccr_report',
      entityId: ccrId,
      detail: { suggestions },
    });
    await client.query('COMMIT');
    return {
      ccr_id: report.ccr_id,
      pws_id: report.pws_id,
      product_space_id: report.product_space_id,
      country: report.country,
      status: 'approved',
      block_required: report.block_required,
      hits: report.hits,
      decided_by: actor.id,
      created_at: report.created_at ? new Date(report.created_at).toISOString() : null,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function decideLawReview(
  pool: Pool,
  lawReviewId: string,
  input: { approved: boolean; conclusion?: string | null | undefined; actor: { id: string; roles: string[] } },
  via: CredentialVia,
) {
  if (!input.actor.roles.includes('internal_compliance')) {
    throw new AppError(403, 'requires internal_compliance role');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query<{
      law_review_id: string; tenant_id: string; product_space_id: string; pws_id: string;
      domain: string; status: string; conclusion: string | null; decided_by: string | null;
      decided_at: Date | null;
    }>(
      `SELECT law_review_id, tenant_id, product_space_id, pws_id, domain, status,
              conclusion, decided_by, decided_at
         FROM law_reviews WHERE law_review_id = $1 FOR UPDATE`,
      [lawReviewId],
    );
    const review = current.rows[0];
    if (!review) throw new AppError(404, 'law review not found');
    if (review.status !== 'pending') throw new AppError(409, 'law review already decided');
    const nextStatus = input.approved ? 'approved' : 'rejected';
    const conclusion = input.conclusion ?? null;
    await client.query(
      `UPDATE law_reviews SET status = $2, conclusion = $3, decided_by = $4, decided_at = now()
        WHERE law_review_id = $1`,
      [lawReviewId, nextStatus, conclusion, input.actor.id],
    );
    await client.query(
      `UPDATE ops_todos SET status = 'resolved', resolved_at = now(), resolution = $3
        WHERE tenant_id = $1 AND todo_type = 'law_review' AND entity_id = $2
          AND status IN ('open', 'escalated')`,
      [review.tenant_id, lawReviewId, nextStatus],
    );
    await appendAudit(client, {
      tenantId: review.tenant_id, actorId: input.actor.id, actorRoles: input.actor.roles, via,
      action: 'ccr.law_review_decision', entityType: 'law_review', entityId: lawReviewId,
      detail: { approved: input.approved, conclusion },
    });
    await client.query('COMMIT');
    return {
      law_review_id: review.law_review_id,
      pws_id: review.pws_id,
      product_space_id: review.product_space_id,
      domain: review.domain,
      status: nextStatus,
      conclusion,
      decided_by: input.actor.id,
      decided_at: new Date().toISOString(),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
