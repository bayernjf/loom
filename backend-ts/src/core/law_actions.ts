import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';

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
