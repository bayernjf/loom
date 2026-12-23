import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import { activeWordlistEntries, evaluateCcr, type CcrEntry } from './compliance_read.js';

interface LawReviewRow {
  law_review_id: string;
  pws_id: string;
  product_space_id: string;
  domain: string;
  status: string;
  conclusion: string | null;
  decided_by: string | null;
  decided_at: Date | null;
}

function isoOffset(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return new Date(value)
    .toISOString()
    .replace(/\.000Z$/, '+00:00')
    .replace(/Z$/, '+00:00');
}

export async function runCcr(
  pool: Pool,
  pwsId: string,
  body: { country?: string | null | undefined; actor: { id: string; roles: string[] } },
  via: CredentialVia = 'declared',
) {
  const actor = body.actor;
  if (!actor.roles.includes('internal_compliance')) {
    throw new AppError(403, 'requires internal_compliance role');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const snapshotResult = await client.query<{
      pws_id: string;
      tenant_id: string;
      product_space_id: string;
      status: string;
      is_active: boolean;
      snapshot: unknown;
    }>(
      `SELECT pws_id, tenant_id, product_space_id, status, is_active, snapshot
         FROM pws_snapshots WHERE pws_id = $1 FOR UPDATE`,
      [pwsId],
    );
    const snapshot = snapshotResult.rows[0];
    if (!snapshot) throw new AppError(404, 'pws snapshot not found');
    if (snapshot.status !== 'frozen' || !snapshot.is_active) {
      throw new AppError(
        409,
        `PWS ${pwsId} is ${snapshot.status}, only active frozen is cleanable`,
      );
    }
    const psResult = await client.query<{
      industry_tag: string | null;
      sensitive_industry: boolean;
    }>(
      `SELECT industry_tag, sensitive_industry FROM product_spaces WHERE product_space_id = $1`,
      [snapshot.product_space_id],
    );
    const ps = psResult.rows[0] ?? { industry_tag: null, sensitive_industry: false };
    const now = new Date();
    const country = body.country ?? null;
    const allEntries = await activeWordlistEntries(pool, ps.industry_tag, now);
    const entries: CcrEntry[] = allEntries
      .filter((entry) => entry.country === null || entry.country === country)
      .map((entry) => {
        const layer = entry.layer
          ? entry.layer
          : entry.country
            ? 'country'
            : 'base';
        return {
          entry_id: entry.entry_id,
          word: entry.word,
          level: entry.level,
          action: entry.action,
          downgrade_target: entry.downgrade_target ?? null,
          country: entry.country ?? null,
          layer,
          industry: entry.industry ?? null,
          effective_from: entry.effective_from ?? null,
          effective_until: entry.effective_until ?? null,
        };
      });
    const snapshotObj =
      snapshot.snapshot && typeof snapshot.snapshot === 'object'
        ? (snapshot.snapshot as Record<string, unknown>)
        : {};
    const atoms = Array.isArray(snapshotObj.atoms) ? snapshotObj.atoms : [];
    const textBlob = atoms
      .map((atom) =>
        atom && typeof atom === 'object'
          ? String((atom as { content?: unknown }).content ?? '')
          : '',
      )
      .join(' ');
    const result = evaluateCcr(entries, textBlob);
    const ccrId = randomUUID();
    const hits = { bans: result.bans, downgrades: result.downgrades };
    const inserted = await client.query<{ created_at: Date | null }>(
      `INSERT INTO ccr_reports
         (ccr_id, tenant_id, product_space_id, pws_id, country, status, block_required,
          hits, wordlist_context, run_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, now())
       RETURNING created_at`,
      [
        ccrId,
        snapshot.tenant_id,
        snapshot.product_space_id,
        pwsId,
        country,
        result.status,
        result.block_required,
        JSON.stringify(hits),
        JSON.stringify({
          entry_ids: entries.map((entry) => entry.entry_id),
          evaluated_at: now.toISOString().replace(/\.\d{3}Z$/, '+00:00'),
          industry: ps.industry_tag,
        }),
        actor.id,
      ],
    );
    const createdAt = inserted.rows[0]?.created_at ?? now;

    let lawReview: Record<string, unknown> | null = null;
    const domains = await client.query<{ code: string }>(
      `SELECT code FROM cp_law_sensitive_domains WHERE status = 'active'`,
    );
    const activeCodes = new Set(domains.rows.map((row) => row.code));
    let domain: string | null = null;
    if (ps.industry_tag && activeCodes.has(ps.industry_tag)) {
      domain = ps.industry_tag;
    } else if (ps.sensitive_industry) {
      domain = ps.industry_tag || 'sensitive_other';
    }
    if (domain !== null) {
      const existing = await client.query<LawReviewRow>(
        `SELECT law_review_id, pws_id, product_space_id, domain, status, conclusion,
                decided_by, decided_at
           FROM law_reviews WHERE pws_id = $1 LIMIT 1`,
        [pwsId],
      );
      let law = existing.rows[0];
      if (!law) {
        const lawId = randomUUID();
        const insertedLaw = await client.query<LawReviewRow>(
          `INSERT INTO law_reviews
             (law_review_id, tenant_id, product_space_id, pws_id, domain, status, created_at)
           VALUES ($1, $2, $3, $4, $5, 'pending', now())
           RETURNING law_review_id, pws_id, product_space_id, domain, status,
                     conclusion, decided_by, decided_at`,
          [lawId, snapshot.tenant_id, snapshot.product_space_id, pwsId, domain],
        );
        law = insertedLaw.rows[0]!;
        const hoursRow = await client.query<{ value: unknown }>(
          `SELECT value FROM config_items WHERE key = 'ccr.law_review_due_hours'`,
        );
        const dueHours = Number(hoursRow.rows[0]?.value ?? 48);
        await client.query(
          `INSERT INTO ops_todos
             (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
              detail, due_at, created_at)
           VALUES (gen_random_uuid(), $1, 'law_review', 'law_review', $2, 'open',
                   'internal_compliance', $3::jsonb, $4, now())`,
          [
            snapshot.tenant_id,
            lawId,
            JSON.stringify({ domain, pws_id: pwsId }),
            new Date(now.getTime() + dueHours * 3600 * 1000),
          ],
        );
        await appendAudit(client, {
          tenantId: snapshot.tenant_id,
          actorId: null,
          actorRoles: null,
          action: 'ccr.law_review_triggered',
          entityType: 'law_review',
          entityId: lawId,
          detail: { domain, pws_id: pwsId },
          via: 'declared',
        });
      }
      lawReview = {
        law_review_id: law.law_review_id,
        pws_id: law.pws_id,
        product_space_id: law.product_space_id,
        domain: law.domain,
        status: law.status,
        conclusion: law.conclusion,
        decided_by: law.decided_by,
        decided_at: isoOffset(law.decided_at),
      };
    }
    await appendAudit(client, {
      tenantId: snapshot.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'ccr.run',
      entityType: 'ccr_report',
      entityId: ccrId,
      detail: {
        pws_id: pwsId,
        country,
        status: result.status,
        block_required: result.block_required,
      },
      via,
    });
    await client.query('COMMIT');
    return {
      report: {
        ccr_id: ccrId,
        pws_id: pwsId,
        product_space_id: snapshot.product_space_id,
        country,
        status: result.status,
        block_required: result.block_required,
        hits,
        decided_by: null,
        created_at: isoOffset(createdAt),
      },
      law_review: lawReview,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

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
