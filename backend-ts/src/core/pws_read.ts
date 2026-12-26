import type { Pool } from 'pg';

import { AppError } from '../errors.js';

interface PwsRow {
  pws_id: string;
  tenant_id: string;
  product_space_id: string;
  version: string;
  status: string;
  is_active: boolean;
  pool_id: string | null;
  fingerprint: string;
  readiness: unknown;
  refreeze_tier: string | null;
  reason_code: string | null;
  superseded_by: string | null;
  created_by: string | null;
  created_at: Date | null;
  revoked_by: string | null;
  revoked_at: Date | null;
  revoke_reason: string | null;
  snapshot: unknown;
}

interface PwsItemRow {
  item_id: string;
  kind: string;
  ref_id: string;
  dimension_id: string | null;
  seq: number;
  payload: unknown;
}

function iso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function snapshotView(row: PwsRow, items?: PwsItemRow[]) {
  const view: Record<string, unknown> = {
    pws_id: row.pws_id,
    tenant_id: row.tenant_id,
    product_space_id: row.product_space_id,
    version: row.version,
    status: row.status,
    is_active: row.is_active,
    pool_id: row.pool_id,
    fingerprint: row.fingerprint,
    readiness: row.readiness,
    refreeze_tier: row.refreeze_tier,
    reason_code: row.reason_code,
    superseded_by: row.superseded_by,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    revoked_by: row.revoked_by,
    revoked_at: iso(row.revoked_at),
    revoke_reason: row.revoke_reason,
    snapshot: row.snapshot,
  };
  if (items !== undefined) {
    view.items = items.map((item) => ({
      item_id: item.item_id,
      kind: item.kind,
      ref_id: item.ref_id,
      dimension_id: item.dimension_id,
      seq: item.seq,
      payload: item.payload,
    }));
  }
  return view;
}

const PWS_COLUMNS = `pws_id, tenant_id, product_space_id, version, status, is_active,
  pool_id, fingerprint, readiness, refreeze_tier, reason_code, superseded_by,
  created_by, created_at, revoked_by, revoked_at, revoke_reason, snapshot`;

function versionMajor(version: string): number {
  if (!version.startsWith('v')) return 0;
  const head = version.slice(1).split('.')[0] ?? '';
  return /^\d+$/.test(head) ? Number.parseInt(head, 10) : 0;
}

export async function listPwsVersions(pool: Pool, productSpaceId: string) {
  const space = await pool.query(
    'SELECT 1 FROM product_spaces WHERE product_space_id = $1',
    [productSpaceId],
  );
  if (space.rowCount === 0) throw new AppError(404, 'product space not found');
  const result = await pool.query<PwsRow>(
    `SELECT ${PWS_COLUMNS} FROM pws_snapshots
      WHERE product_space_id = $1
      ORDER BY created_at DESC`,
    [productSpaceId],
  );
  const sorted = [...result.rows].sort((a, b) => {
    const at = a.created_at ? new Date(a.created_at).getTime() : 0;
    const bt = b.created_at ? new Date(b.created_at).getTime() : 0;
    if (at !== bt) return bt - at;
    return versionMajor(b.version) - versionMajor(a.version);
  });
  return sorted.map((row) => snapshotView(row));
}

export async function getPws(pool: Pool, pwsId: string) {
  const result = await pool.query<PwsRow>(
    `SELECT ${PWS_COLUMNS} FROM pws_snapshots WHERE pws_id = $1`,
    [pwsId],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'PWS not found');
  const items = await pool.query<PwsItemRow>(
    `SELECT item_id, kind, ref_id, dimension_id, seq, payload
       FROM pws_snapshot_items WHERE pws_id = $1 ORDER BY seq`,
    [pwsId],
  );
  return snapshotView(row, items.rows);
}

interface CcrRow {
  ccr_id: string;
  pws_id: string;
  product_space_id: string;
  country: string | null;
  status: string;
  block_required: boolean;
  hits: unknown;
  wordlist_context: unknown;
  decided_by: string | null;
  decided_at: Date | null;
  created_at: Date | null;
}

function reportView(row: CcrRow) {
  return {
    ccr_id: row.ccr_id,
    pws_id: row.pws_id,
    product_space_id: row.product_space_id,
    country: row.country,
    status: row.status,
    block_required: row.block_required,
    hits: row.hits,
    decided_by: row.decided_by,
    created_at: iso(row.created_at),
  };
}

export async function listPwsCcrReports(pool: Pool, pwsId: string) {
  const result = await pool.query<CcrRow>(
    `SELECT ccr_id, pws_id, product_space_id, country, status, block_required,
            hits, wordlist_context, decided_by, decided_at, created_at
       FROM ccr_reports WHERE pws_id = $1
      ORDER BY created_at DESC, ccr_id DESC`,
    [pwsId],
  );
  return result.rows.map(reportView);
}

export async function getCcrGate(
  pool: Pool,
  pwsId: string,
  query: Record<string, unknown>,
) {
  const country = typeof query.country === 'string' && query.country ? query.country : null;
  const reportResult = await pool.query<{
    ccr_id: string;
    status: string;
    block_required: boolean;
  }>(
    country === null
      ? `SELECT ccr_id, status, block_required FROM ccr_reports
          WHERE pws_id = $1 AND country IS NULL
          ORDER BY created_at DESC, ccr_id DESC LIMIT 1`
      : `SELECT ccr_id, status, block_required FROM ccr_reports
          WHERE pws_id = $1 AND country = $2
          ORDER BY created_at DESC, ccr_id DESC LIMIT 1`,
    country === null ? [pwsId] : [pwsId, country],
  );
  const report = reportResult.rows[0] ?? null;
  const lawResult = await pool.query<{ status: string }>(
    `SELECT status FROM law_reviews WHERE pws_id = $1 LIMIT 1`,
    [pwsId],
  );
  const law = lawResult.rows[0] ?? null;
  return {
    pws_id: pwsId,
    country,
    latest_report_id: report?.ccr_id ?? null,
    report_status: report?.status ?? null,
    block_required: report?.block_required ?? false,
    cleaning_passed:
      report !== null && (report.status === 'clean' || report.status === 'approved'),
    law_review_required: law !== null,
    law_review_status: law?.status ?? null,
    law_review_passed: law !== null && law.status === 'approved',
  };
}

interface LawRow {
  law_review_id: string;
  pws_id: string;
  product_space_id: string;
  domain: string;
  status: string;
  conclusion: string | null;
  decided_by: string | null;
  decided_at: Date | null;
}

export async function listPwsLawReviews(pool: Pool, pwsId: string) {
  const result = await pool.query<LawRow>(
    `SELECT law_review_id, pws_id, product_space_id, domain, status,
            conclusion, decided_by, decided_at
       FROM law_reviews WHERE pws_id = $1
      ORDER BY created_at`,
    [pwsId],
  );
  return result.rows.map((row) => ({
    law_review_id: row.law_review_id,
    pws_id: row.pws_id,
    product_space_id: row.product_space_id,
    domain: row.domain,
    status: row.status,
    conclusion: row.conclusion,
    decided_by: row.decided_by,
    decided_at: iso(row.decided_at),
  }));
}
