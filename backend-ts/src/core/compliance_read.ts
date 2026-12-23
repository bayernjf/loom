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

const CCR_SEVERITY: Record<string, number> = {
  blocked: 0,
  downgrade_pending: 1,
  approved: 2,
  clean: 3,
};

export async function getComplianceOverview(pool: Pool, query: Record<string, unknown>) {
  const tenantId = query.tenant_id;
  if (typeof tenantId !== 'string' || !tenantId) {
    throw new AppError(422, 'tenant_id: required');
  }
  const snapshots = await pool.query<{
    pws_id: string;
    product_space_id: string;
    version: string;
    tenant_id: string;
  }>(
    `SELECT pws_id, product_space_id, version, tenant_id
       FROM pws_snapshots
      WHERE tenant_id = $1 AND is_active = TRUE AND status = 'frozen'
      ORDER BY created_at DESC, pws_id DESC`,
    [tenantId],
  );
  if (snapshots.rows.length === 0) return { items: [] };
  const pwsIds = snapshots.rows.map((s) => s.pws_id);
  const reports = await pool.query<{
    ccr_id: string;
    pws_id: string;
    country: string | null;
    status: string;
    block_required: boolean;
    hits: Record<string, unknown> | null;
    created_at: Date | null;
  }>(
    `SELECT ccr_id, pws_id, country, status, block_required, hits, created_at
       FROM ccr_reports
      WHERE pws_id = ANY($1)
      ORDER BY created_at DESC, ccr_id DESC`,
    [pwsIds],
  );
  const laws = await pool.query<{
    pws_id: string;
    status: string;
    domain: string;
    conclusion: string | null;
    decided_at: Date | null;
  }>(
    `SELECT pws_id, status, domain, conclusion, decided_at
       FROM law_reviews WHERE pws_id = ANY($1)`,
    [pwsIds],
  );
  const spaceIds = [...new Set(snapshots.rows.map((s) => s.product_space_id))];
  const spaces = await pool.query<{ product_space_id: string; intake_id: string | null }>(
    'SELECT product_space_id, intake_id FROM product_spaces WHERE product_space_id = ANY($1)',
    [spaceIds],
  );
  const spaceById = new Map(spaces.rows.map((row) => [row.product_space_id, row]));
  const intakeIds = [...new Set(spaces.rows.map((r) => r.intake_id).filter((id): id is string => Boolean(id)))];
  const names = new Map<string, string>();
  if (intakeIds.length > 0) {
    const intakes = await pool.query<{ intake_id: string; profile: Record<string, unknown> | null }>(
      'SELECT intake_id, profile FROM product_intake_applications WHERE intake_id = ANY($1)',
      [intakeIds],
    );
    for (const intake of intakes.rows) {
      const name = intake.profile?.product_name;
      if (typeof name === 'string' && name.trim()) names.set(intake.intake_id, name);
    }
  }
  const latestByMarket = new Map<string, Map<string | null, typeof reports.rows[number]>>();
  for (const report of reports.rows) {
    const byMarket = latestByMarket.get(report.pws_id) ?? new Map<string | null, typeof report>();
    if (!byMarket.has(report.country)) byMarket.set(report.country, report);
    latestByMarket.set(report.pws_id, byMarket);
  }
  const lawByPws = new Map(laws.rows.map((law) => [law.pws_id, law]));
  return {
    items: snapshots.rows.map((snapshot) => {
      const markets = [];
      let worst: string | null = null;
      let blockRequired = false;
      let latestAt: Date | null = null;
      for (const report of latestByMarket.get(snapshot.pws_id)?.values() ?? []) {
        const hits = (report.hits ?? {}) as Record<string, unknown>;
        markets.push({
          country: report.country,
          status: report.status,
          block_required: report.block_required,
          created_at: iso(report.created_at),
          bans: Array.isArray(hits.bans) ? hits.bans : [],
          downgrades: Array.isArray(hits.downgrades) ? hits.downgrades : [],
        });
        if (worst === null || (CCR_SEVERITY[report.status] ?? 99) < (CCR_SEVERITY[worst] ?? 99)) {
          worst = report.status;
        }
        blockRequired = blockRequired || report.block_required;
        if (report.created_at && (latestAt === null || new Date(report.created_at) > latestAt)) {
          latestAt = new Date(report.created_at);
        }
      }
      let ccr = null;
      if (worst !== null) {
        markets.sort((a, b) => {
          const aNull = a.country === null ? 0 : 1;
          const bNull = b.country === null ? 0 : 1;
          if (aNull !== bNull) return aNull - bNull;
          return (a.country ?? '').localeCompare(b.country ?? '');
        });
        ccr = {
          worst_status: worst,
          block_required: blockRequired,
          latest_at: iso(latestAt),
          markets,
        };
      }
      const law = lawByPws.get(snapshot.pws_id);
      const lawView = law
        ? {
            status: law.status,
            domain: law.domain,
            conclusion: law.conclusion,
            decided_at: iso(law.decided_at),
          }
        : null;
      const productSpace = spaceById.get(snapshot.product_space_id);
      const intakeId = productSpace?.intake_id ?? null;
      return {
        pws_id: snapshot.pws_id,
        product_space_id: snapshot.product_space_id,
        intake_id: intakeId,
        product_name: intakeId ? names.get(intakeId) ?? null : null,
        version: snapshot.version,
        ccr,
        law_review: lawView,
      };
    }),
  };
}
