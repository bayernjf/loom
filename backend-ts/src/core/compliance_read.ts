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

export interface AdminWordlistRow {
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

const WORDLIST_LAYERS = new Set(['country', 'platform', 'base']);
const ACTION_SEVERITY: Record<string, number> = { ban: 0, downgrade: 1 };
const LEVEL_SEVERITY: Record<string, number> = { critical: 0, high: 1 };

export interface WordlistUpsertInput {
  word: string;
  level: 'critical' | 'high';
  action: 'ban' | 'downgrade';
  downgrade_target?: string | null | undefined;
  country?: string | null | undefined;
  industry?: string | null | undefined;
  layer?: 'country' | 'platform' | 'base' | null | undefined;
  effective_from?: string | null | undefined;
  effective_until?: string | null | undefined;
}

interface WordlistDbRow extends AdminWordlistRow {
  created_by: string | null;
}

function wordlistView(row: AdminWordlistRow) {
  return {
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
  };
}

function normalizeLayer(layer: string | null | undefined, country: string | null | undefined): string {
  if (layer !== undefined && layer !== null) {
    if (!WORDLIST_LAYERS.has(layer)) throw new AppError(422, `unknown compliance layer: ${layer}`);
    return layer;
  }
  return country ? 'country' : 'base';
}

function validateWordlistBody(body: WordlistUpsertInput): void {
  if (body.action === 'downgrade' && !(body.downgrade_target ?? '').trim()) {
    throw new AppError(422, 'downgrade_target is required when action=downgrade');
  }
  const from = body.effective_from ? new Date(body.effective_from) : null;
  const until = body.effective_until ? new Date(body.effective_until) : null;
  if (from && until && until < from) {
    throw new AppError(422, 'effective_until must not be earlier than effective_from');
  }
}

function inEffectiveWindow(
  body: { effective_from?: string | null | undefined; effective_until?: string | null | undefined },
  now: Date,
): boolean {
  const from = body.effective_from ? new Date(body.effective_from) : null;
  const until = body.effective_until ? new Date(body.effective_until) : null;
  return !((from && from > now) || (until && until < now));
}

async function readyTodoDueDays(client: { query: Pool['query'] }): Promise<number> {
  const res = await client.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = 'pws.ready_todo_due_days'`,
  );
  const n = Number(res.rows[0]?.value ?? 7);
  return Number.isFinite(n) ? n : 7;
}

/** Q51: scan active frozen snapshots, draft FCWs and unpublished content for a wordlist entry. */
export async function rescanForEntry(client: { query: Pool['query'] }, entry: AdminWordlistRow): Promise<unknown[]> {
  const now = new Date();
  if (entry.status !== 'active') return [];
  if (entry.effective_from && new Date(entry.effective_from) > now) return [];
  if (entry.effective_until && new Date(entry.effective_until) < now) return [];
  const snapshots = await client.query<{
    pws_id: string; product_space_id: string; tenant_id: string; version: string;
    snapshot: { atoms?: Array<{ content?: unknown }> } | null;
  }>(
    `SELECT pws_id, product_space_id, tenant_id, version, snapshot
       FROM pws_snapshots WHERE is_active = TRUE AND status = 'frozen'`,
  );
  const impacted: Array<Record<string, unknown>> = [];
  const needle = entry.word.toLocaleLowerCase();
  const dueDays = await readyTodoDueDays(client);
  for (const snapshot of snapshots.rows) {
    const psRes = await client.query<{ industry_tag: string | null }>(
      'SELECT industry_tag FROM product_spaces WHERE product_space_id = $1',
      [snapshot.product_space_id],
    );
    const ps = psRes.rows[0];
    if (entry.industry !== null && entry.industry !== (ps?.industry_tag ?? null)) continue;
    const atoms = snapshot.snapshot?.atoms ?? [];
    const snapshotText = atoms.map((a) => String(a.content ?? '')).join(' ');
    if (!snapshotText.toLocaleLowerCase().includes(needle)) continue;
    const open = await client.query<{ todo_id: string }>(
      `SELECT todo_id FROM ops_todos
        WHERE tenant_id = $1 AND todo_type = 'wordlist_rescan'
          AND entity_type = 'pws_snapshot' AND entity_id = $2
          AND status IN ('open', 'escalated') LIMIT 1`,
      [snapshot.tenant_id, snapshot.pws_id],
    );
    let todoId = open.rows[0]?.todo_id ?? null;
    if (!todoId) {
      const inserted = await client.query<{ todo_id: string }>(
        `INSERT INTO ops_todos
           (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role, detail, due_at, created_at)
         VALUES (gen_random_uuid(), $1, 'wordlist_rescan', 'pws_snapshot', $2, 'open', 'whitelist_owner', $3::jsonb, $4, now())
         RETURNING todo_id`,
        [
          snapshot.tenant_id, snapshot.pws_id,
          JSON.stringify({
            reason_code: 'wordlist_hit', entry_id: entry.entry_id,
            word: entry.word, country: entry.country,
          }),
          new Date(now.getTime() + dueDays * 86400 * 1000),
        ],
      );
      todoId = inserted.rows[0]!.todo_id;
      await client.query(
        `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
         VALUES (gen_random_uuid(), $1, NULL, NULL, 'ccr.wordlist_rescan', 'pws_snapshot', $2, $3::jsonb, now())`,
        [snapshot.tenant_id, snapshot.pws_id, JSON.stringify({ entry_id: entry.entry_id, word: entry.word })],
      );
    }
    impacted.push({
      pws_id: snapshot.pws_id,
      product_space_id: snapshot.product_space_id,
      tenant_id: snapshot.tenant_id,
      version: snapshot.version,
      country: entry.country,
      todo_id: todoId,
    });
  }
  const hitPwsIds = impacted.map((row) => row.pws_id as string);
  if (hitPwsIds.length > 0) {
    const drafts = await client.query<{ final_id: string; tenant_id: string; pws_id: string }>(
      `SELECT final_id, tenant_id, pws_id FROM final_content_whitelists
        WHERE pws_id = ANY($1) AND publish_status = 'draft'`,
      [hitPwsIds],
    );
    for (const fcw of drafts.rows) {
      const open = await client.query(
        `SELECT 1 FROM ops_todos WHERE tenant_id = $1 AND todo_type = 'wordlist_rescan'
          AND entity_type = 'final_content_whitelist' AND entity_id = $2
          AND status IN ('open', 'escalated') LIMIT 1`,
        [fcw.tenant_id, fcw.final_id],
      );
      if (open.rows[0]) continue;
      await client.query(
        `INSERT INTO ops_todos
           (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role, detail, due_at, created_at)
         VALUES (gen_random_uuid(), $1, 'wordlist_rescan', 'final_content_whitelist', $2, 'open', 'operations', $3::jsonb, $4, now())`,
        [fcw.tenant_id, fcw.final_id, JSON.stringify({
          reason_code: 'wordlist_hit', entry_id: entry.entry_id, word: entry.word,
          country: entry.country, pws_id: fcw.pws_id,
        }), new Date(now.getTime() + dueDays * 86400 * 1000)],
      );
      await client.query(
        `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
         VALUES (gen_random_uuid(), $1, NULL, NULL, 'ccr.wordlist_rescan', 'final_content_whitelist', $2, $3::jsonb, now())`,
        [fcw.tenant_id, fcw.final_id, JSON.stringify({ entry_id: entry.entry_id, word: entry.word })],
      );
    }
    const hitPsIds = [...new Set(impacted.map((row) => row.product_space_id as string))];
    const products = await client.query<{
      content_id: string; tenant_id: string; product_space_id: string;
      final_id: string | null; body: string | null;
    }>(
      `SELECT content_id, tenant_id, product_space_id, final_id, body
         FROM content_products
        WHERE product_space_id = ANY($1) AND status <> 'discarded' AND body IS NOT NULL
          AND (published_url IS NULL OR platform_post_id IS NULL OR published_at IS NULL)`,
      [hitPsIds],
    );
    for (const product of products.rows) {
      if (!(product.body ?? '').toLocaleLowerCase().includes(needle)) continue;
      const open = await client.query(
        `SELECT 1 FROM ops_todos WHERE tenant_id = $1 AND todo_type = 'wordlist_rescan'
          AND entity_type = 'content_product' AND entity_id = $2
          AND status IN ('open', 'escalated') LIMIT 1`,
        [product.tenant_id, product.content_id],
      );
      if (open.rows[0]) continue;
      await client.query(
        `INSERT INTO ops_todos
           (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role, detail, due_at, created_at)
         VALUES (gen_random_uuid(), $1, 'wordlist_rescan', 'content_product', $2, 'open', 'internal_compliance', $3::jsonb, $4, now())`,
        [product.tenant_id, product.content_id, JSON.stringify({
          reason_code: 'wordlist_hit', entry_id: entry.entry_id, word: entry.word,
          country: entry.country, product_space_id: product.product_space_id, final_id: product.final_id,
        }), new Date(now.getTime() + dueDays * 86400 * 1000)],
      );
      await client.query(
        `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
         VALUES (gen_random_uuid(), $1, NULL, NULL, 'ccr.wordlist_rescan', 'content_product', $2, $3::jsonb, now())`,
        [product.tenant_id, product.content_id, JSON.stringify({ entry_id: entry.entry_id, word: entry.word })],
      );
    }
  }
  return impacted;
}

async function auditWordlist(
  client: { query: Pool['query'] }, actor: { id: string; roles: string[] },
  action: string, entryId: string, detail: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
     VALUES (gen_random_uuid(), '_platform', $1, $2::jsonb, $3, 'compliance_wordlist', $4, $5::jsonb, now())`,
    [actor.id, JSON.stringify(actor.roles), action, entryId, JSON.stringify(detail)],
  );
}

function requireWordlistEditor(actor: { roles: string[] }): void {
  if (!actor.roles.includes('operations') && !actor.roles.includes('internal_compliance')) {
    throw new AppError(403, 'wordlist edit requires operations/internal_compliance');
  }
}

const WORDLIST_COLUMNS = `entry_id, word, level, action, downgrade_target, country, industry,
  layer, status, effective_from, effective_until, activated_at`;

export async function createAdminWordlist(
  pool: Pool, body: WordlistUpsertInput, actor: { id: string; roles: string[] },
) {
  requireWordlistEditor(actor);
  validateWordlistBody(body);
  const layer = normalizeLayer(body.layer, body.country);
  const now = new Date();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query<AdminWordlistRow>(
      `INSERT INTO compliance_wordlist
         (entry_id, word, level, action, downgrade_target, country, industry, layer,
          effective_from, effective_until, activated_at, status, created_by, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active', $11, now(), now())
       RETURNING ${WORDLIST_COLUMNS}`,
      [
        body.word, body.level, body.action, body.downgrade_target ?? null,
        body.country ?? null, body.industry ?? null, layer,
        body.effective_from ? new Date(body.effective_from) : null,
        body.effective_until ? new Date(body.effective_until) : null,
        inEffectiveWindow(body, now) ? now : null, actor.id,
      ],
    );
    const entry = inserted.rows[0]!;
    await auditWordlist(client, actor, 'wl.create', entry.entry_id, {
      word: entry.word, level: entry.level, action: entry.action,
    });
    const impacted = await rescanForEntry(client, entry);
    await client.query('COMMIT');
    return { ...wordlistView(entry), q51_impacted: impacted };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateAdminWordlist(
  pool: Pool, entryId: string, body: WordlistUpsertInput, actor: { id: string; roles: string[] },
) {
  requireWordlistEditor(actor);
  validateWordlistBody(body);
  const layer = normalizeLayer(body.layer, body.country);
  const now = new Date();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query<AdminWordlistRow>(
      `UPDATE compliance_wordlist SET
         word = $2, level = $3, action = $4, downgrade_target = $5, country = $6,
         industry = $7, layer = $8, effective_from = $9, effective_until = $10,
         activated_at = $11, status = 'active', updated_at = now()
       WHERE entry_id = $1
       RETURNING ${WORDLIST_COLUMNS}`,
      [
        entryId, body.word, body.level, body.action, body.downgrade_target ?? null,
        body.country ?? null, body.industry ?? null, layer,
        body.effective_from ? new Date(body.effective_from) : null,
        body.effective_until ? new Date(body.effective_until) : null,
        inEffectiveWindow(body, now) ? now : null,
      ],
    );
    const entry = updated.rows[0];
    if (!entry) throw new AppError(404, 'wordlist entry not found');
    await auditWordlist(client, actor, 'wl.update', entryId, {
      word: entry.word, level: entry.level, action: entry.action,
    });
    const impacted = await rescanForEntry(client, entry);
    await client.query('COMMIT');
    return { ...wordlistView(entry), q51_impacted: impacted };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archiveAdminWordlist(
  pool: Pool, entryId: string, actor: { id: string; roles: string[] },
) {
  requireWordlistEditor(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query<AdminWordlistRow>(
      `UPDATE compliance_wordlist SET status = 'archived', updated_at = now()
        WHERE entry_id = $1 RETURNING ${WORDLIST_COLUMNS}`,
      [entryId],
    );
    const entry = updated.rows[0];
    if (!entry) throw new AppError(404, 'wordlist entry not found');
    await auditWordlist(client, actor, 'wl.archive', entryId, { word: entry.word });
    await client.query('COMMIT');
    return { archived: entryId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface CcrEntry {
  entry_id: string; word: string; level: string; action: string;
  downgrade_target: string | null; country: string | null; layer: string;
  industry?: string | null | undefined; effective_from?: Date | null; effective_until?: Date | null;
}

export function evaluateCcr(entries: CcrEntry[], textBlob: string) {
  const haystack = textBlob.toLocaleLowerCase();
  const matched = entries.filter((e) => e.word && haystack.includes(e.word.toLocaleLowerCase()));
  const byWord = new Map<string, CcrEntry[]>();
  for (const e of matched) {
    const list = byWord.get(e.word) ?? [];
    list.push(e);
    byWord.set(e.word, list);
  }
  const layerPriority: Record<string, number> = { country: 0, platform: 1, base: 2 };
  const resolved: CcrEntry[] = [];
  for (const rows of byWord.values()) {
    resolved.push(
      [...rows].sort((a, b) =>
        (layerPriority[a.layer] ?? 9) - (layerPriority[b.layer] ?? 9) ||
        (ACTION_SEVERITY[a.action] ?? 9) - (ACTION_SEVERITY[b.action] ?? 9) ||
        (LEVEL_SEVERITY[a.level] ?? 9) - (LEVEL_SEVERITY[b.level] ?? 9),
      )[0]!,
    );
  }
  const bans = resolved.filter((e) => e.action === 'ban').map((e) => ({
    word: e.word, level: e.level, layer: e.layer, country: e.country, entry_id: e.entry_id,
  }));
  const downgrades = resolved.filter((e) => e.action === 'downgrade').map((e) => ({
    word: e.word, level: e.level, layer: e.layer, country: e.country,
    downgrade_target: e.downgrade_target, entry_id: e.entry_id,
  }));
  const status = bans.length ? 'blocked' : downgrades.length ? 'downgrade_pending' : 'clean';
  return { status, block_required: bans.length > 0, bans, downgrades };
}

export async function activeWordlistEntries(pool: Pool, industry: string | null, now: Date) {
  const rows = await pool.query<AdminWordlistRow & { entry_id: string; downgrade_target: string | null }>(
    `SELECT entry_id, word, level, action, downgrade_target, country, industry, layer,
            status, effective_from, effective_until, activated_at
       FROM compliance_wordlist WHERE status = 'active' ORDER BY created_at ASC`,
  );
  return rows.rows.filter((e) => {
    if (e.industry !== null && e.industry !== industry) return false;
    if (e.effective_from && new Date(e.effective_from) > now) return false;
    if (e.effective_until && new Date(e.effective_until) < now) return false;
    return true;
  });
}
