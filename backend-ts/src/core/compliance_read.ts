import type { Pool } from 'pg';

import { parsePaging } from './observability_read.js';
import { AppError } from '../errors.js';

interface CcrRow {
  ccr_id: string;
  tenant_id: string;
  product_space_id: string;
  pws_id: string;
  country: string | null;
  status: string;
  block_required: boolean;
  hits: unknown;
  wordlist_context: unknown;
  decided_by: string | null;
  decided_at: Date | null;
  created_at: Date | null;
}

function iso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function ccrHistoryItem(row: CcrRow) {
  return {
    ccr_id: row.ccr_id,
    pws_id: row.pws_id,
    product_space_id: row.product_space_id,
    country: row.country,
    status: row.status,
    block_required: row.block_required,
    created_at: iso(row.created_at),
  };
}

export async function listCcrHistory(pool: Pool, query: Record<string, unknown>) {
  const tenantId = query.tenant_id;
  if (typeof tenantId !== 'string' || !tenantId) {
    throw new AppError(422, 'tenant_id: required');
  }
  const pwsId = typeof query.pws_id === 'string' && query.pws_id ? query.pws_id : null;
  const country = typeof query.country === 'string' && query.country ? query.country : null;
  const paging = parsePaging(query, { limit: 50, maxLimit: 200 });
  const where = ['tenant_id = $1'];
  const params: unknown[] = [tenantId];
  if (pwsId !== null) {
    params.push(pwsId);
    where.push(`pws_id = $${params.length}`);
  }
  if (country !== null) {
    params.push(country);
    where.push(`country = $${params.length}`);
  }
  const countResult = await pool.query<{ total: string | number }>(
    `SELECT COUNT(*) AS total FROM ccr_reports WHERE ${where.join(' AND ')}`,
    params,
  );
  const rows = await pool.query<CcrRow>(
    `SELECT ccr_id, tenant_id, product_space_id, pws_id, country, status,
            block_required, hits, wordlist_context, decided_by, decided_at, created_at
       FROM ccr_reports
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC, ccr_id DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, paging.limit, paging.offset],
  );
  return {
    items: rows.rows.map(ccrHistoryItem),
    total: Number(countResult.rows[0]?.total ?? 0),
    limit: paging.limit,
    offset: paging.offset,
  };
}

export async function getCcrDetail(pool: Pool, ccrId: string, query: Record<string, unknown>) {
  const tenantId = query.tenant_id;
  if (typeof tenantId !== 'string' || !tenantId) {
    throw new AppError(422, 'tenant_id: required');
  }
  const result = await pool.query<CcrRow>(
    `SELECT ccr_id, tenant_id, product_space_id, pws_id, country, status,
            block_required, hits, wordlist_context, decided_by, decided_at, created_at
       FROM ccr_reports WHERE ccr_id = $1`,
    [ccrId],
  );
  const row = result.rows[0];
  if (!row || row.tenant_id !== tenantId) {
    throw new AppError(404, 'ccr report not found');
  }
  return {
    ...ccrHistoryItem(row),
    hits: row.hits,
    wordlist_context: row.wordlist_context,
    decided_by: row.decided_by,
    decided_at: iso(row.decided_at),
  };
}

interface LawRow {
  law_review_id: string;
  tenant_id: string;
  product_space_id: string;
  pws_id: string;
  domain: string;
  status: string;
  conclusion: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  created_at: Date | null;
}

export async function listTenantLawReviews(pool: Pool, query: Record<string, unknown>) {
  const tenantId = query.tenant_id;
  if (typeof tenantId !== 'string' || !tenantId) {
    throw new AppError(422, 'tenant_id: required');
  }
  const config = await pool.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = 'ccr.law_review_due_hours'`,
  );
  const dueHours = Number(config.rows[0]?.value ?? 48);
  const result = await pool.query<LawRow>(
    `SELECT law_review_id, tenant_id, product_space_id, pws_id, domain, status,
            conclusion, decided_by, decided_at, created_at
       FROM law_reviews
      WHERE tenant_id = $1
      ORDER BY created_at DESC, law_review_id DESC`,
    [tenantId],
  );
  const now = Date.now();
  return result.rows.map((row) => {
    let remaining: number | null = null;
    let slaState: string;
    if (row.status !== 'pending') {
      slaState = 'resolved';
    } else {
      const due = new Date(row.created_at ?? new Date()).getTime() + dueHours * 3600 * 1000;
      const diff = Math.trunc((due - now) / 1000);
      if (diff <= 0) {
        remaining = 0;
        slaState = 'overdue';
      } else {
        remaining = diff;
        slaState = 'normal';
      }
    }
    return {
      law_review_id: row.law_review_id,
      pws_id: row.pws_id,
      product_space_id: row.product_space_id,
      domain: row.domain,
      status: row.status,
      conclusion: row.conclusion,
      decided_by: row.decided_by,
      decided_at: iso(row.decided_at),
      created_at: iso(row.created_at),
      sla_remaining_seconds: remaining,
      sla_state: slaState,
    };
  });
}

interface WordlistRow {
  word: string;
  level: string;
  action: string;
  country: string | null;
  layer: string;
  effective_from: Date | null;
  effective_until: Date | null;
}

export async function listCustomerWordlist(pool: Pool, query: Record<string, unknown>) {
  const level = typeof query.level === 'string' && query.level ? query.level : null;
  const layer = typeof query.layer === 'string' && query.layer ? query.layer : null;
  const where = [`status = 'active'`];
  const params: unknown[] = [];
  if (level !== null) {
    params.push(level);
    where.push(`level = $${params.length}`);
  }
  if (layer !== null) {
    params.push(layer);
    where.push(`layer = $${params.length}`);
  }
  const rows = await pool.query<WordlistRow>(
    `SELECT word, level, action, country, layer, effective_from, effective_until
       FROM compliance_wordlist
      WHERE ${where.join(' AND ')}
      ORDER BY created_at ASC`,
    params,
  );
  return rows.rows.map((row) => ({
    word: row.word,
    level: row.level,
    action: row.action,
    country: row.country,
    layer: row.layer,
    effective_from: iso(row.effective_from),
    effective_until: iso(row.effective_until),
  }));
}

interface AdminWordlistRow {
  entry_id: string;
  word: string;
  level: string;
  action: string;
  downgrade_target: string | null;
  country: string | null;
  industry: string | null;
  layer: string;
  status: string;
  effective_from: Date | null;
  effective_until: Date | null;
  activated_at: Date | null;
}

export async function listAdminWordlist(pool: Pool, query: Record<string, unknown>) {
  const status =
    query.status === undefined ? 'active' : typeof query.status === 'string' ? query.status : '';
  const level = typeof query.level === 'string' && query.level ? query.level : null;
  const where: string[] = [];
  const params: unknown[] = [];
  if (status !== '') {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  if (level !== null) {
    params.push(level);
    where.push(`level = $${params.length}`);
  }
  const rows = await pool.query<AdminWordlistRow>(
    `SELECT entry_id, word, level, action, downgrade_target, country, industry,
            layer, status, effective_from, effective_until, activated_at
       FROM compliance_wordlist
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at ASC`,
    params,
  );
  return rows.rows.map((row) => ({
    entry_id: row.entry_id,
    word: row.word,
    level: row.level,
    action: row.action,
    downgrade_target: row.downgrade_target,
    country: row.country,
    industry: row.industry,
    layer: row.layer,
    status: row.status,
    effective_from: iso(row.effective_from),
    effective_until: iso(row.effective_until),
    activated_at: iso(row.activated_at),
  }));
}
