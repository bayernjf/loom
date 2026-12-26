import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { verifyAgentKey } from './api_keys.js';
import { parseBearer } from './staff_auth.js';
import { activeWordlistEntries, evaluateCcr } from './compliance_read.js';
import { appendAudit } from './audit.js';

const QUALITY_THRESHOLD_KEY = 'content.ai_quality_threshold';

interface ContentRow {
  content_id: string;
  tenant_id: string;
  product_space_id: string;
  final_id: string;
  goal: string;
  platform: string;
  slot_id: string | null;
  country: string | null;
  kind: string;
  language: string;
  body: string | null;
  review_hits: unknown;
  status: string;
  reject_reason: string | null;
  regenerate_count: number;
  created_by: string | null;
  created_at: Date;
  updated_at: Date | null;
  quality_score: number | null;
  quality_issues: unknown;
  discard_reason: string | null;
  published_url: string | null;
  platform_post_id: string | null;
  published_at: Date | null;
}

const CONTENT_COLUMNS = `content_id, tenant_id, product_space_id, final_id, goal,
  platform, slot_id, country, kind, language, body, review_hits, status,
  reject_reason, regenerate_count, created_by, created_at, updated_at,
  quality_score, quality_issues, discard_reason, published_url,
  platform_post_id, published_at`;

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

async function qualityThreshold(pool: Pool): Promise<number> {
  const result = await pool.query<{ value: unknown }>(
    'SELECT value FROM config_items WHERE key = $1',
    [QUALITY_THRESHOLD_KEY],
  );
  if (!result.rows[0]) return 0.85;
  const value = Number(result.rows[0].value as string | number);
  return Number.isFinite(value) ? value : 0.85;
}

function contentView(row: ContentRow, threshold: number, includeBody: boolean) {
  const view: Record<string, unknown> = {
    content_id: row.content_id,
    tenant_id: row.tenant_id,
    product_space_id: row.product_space_id,
    final_id: row.final_id,
    goal: row.goal,
    platform: row.platform,
    slot_id: row.slot_id,
    country: row.country,
    kind: row.kind,
    language: row.language,
  };
  if (includeBody) view.body = row.body;
  Object.assign(view, {
    review_hits: row.review_hits,
    status: row.status,
    reject_reason: row.reject_reason,
    regenerate_count: row.regenerate_count,
    created_at: iso(row.created_at),
    discard_reason: row.discard_reason,
    published_url: row.published_url,
    platform_post_id: row.platform_post_id,
    published_at: iso(row.published_at),
    quality_score: row.quality_score,
    quality_issues: row.quality_issues,
    quality_threshold: threshold,
    quality_advisory:
      row.quality_score === null || row.quality_score === undefined
        ? null
        : row.quality_score < threshold,
  });
  return view;
}

export async function listReadyToPublish(pool: Pool) {
  const threshold = await qualityThreshold(pool);
  const rows = await pool.query<ContentRow>(
    `SELECT ${CONTENT_COLUMNS} FROM content_products
      WHERE status = 'ready_for_publish'
      ORDER BY created_at ASC, content_id ASC`,
  );
  return rows.rows.map((row) => contentView(row, threshold, false));
}

export async function listNeedsAttention(pool: Pool) {
  const threshold = await qualityThreshold(pool);
  const rows = await pool.query<ContentRow>(
    `SELECT ${CONTENT_COLUMNS} FROM content_products
      WHERE status IN ('review', 'revising', 'rejected')
      ORDER BY created_at ASC, content_id ASC`,
  );
  return rows.rows.map((row) => contentView(row, threshold, false));
}

export async function getContent(
  pool: Pool,
  contentId: string,
  tenantId: string | null = null,
) {
  const params: unknown[] = [contentId];
  let tenantClause = '';
  if (tenantId !== null) {
    params.push(tenantId);
    tenantClause = ' AND tenant_id = $2';
  }
  const result = await pool.query<ContentRow>(
    `SELECT ${CONTENT_COLUMNS} FROM content_products
      WHERE content_id = $1${tenantClause}`,
    params,
  );
  const row = result.rows[0];
  if (!row) return null;
  const threshold = await qualityThreshold(pool);
  return { row, view: contentView(row, threshold, true) };
}

export async function listTenantContent(pool: Pool, tenantId: string) {
  const threshold = await qualityThreshold(pool);
  const rows = await pool.query<ContentRow>(
    `SELECT ${CONTENT_COLUMNS} FROM content_products
      WHERE tenant_id = $1 ORDER BY created_at DESC, content_id DESC`,
    [tenantId],
  );
  return rows.rows.map((row) => contentView(row, threshold, false));
}

interface LanguageRow {
  code: string;
  name: string;
  markets: unknown;
  status: string;
}

export async function listLanguages(pool: Pool, includeArchived: boolean) {
  const rows = await pool.query<LanguageRow>(
    `SELECT code, name, markets, status FROM content_languages
      ${includeArchived ? '' : "WHERE status = 'active'"}
      ORDER BY code ASC`,
  );
  return rows.rows.map((row) => ({
    code: row.code,
    name: row.name,
    markets: Array.isArray(row.markets) ? row.markets : [],
    status: row.status,
  }));
}

export async function eligibleLanguages(pool: Pool, finalId: string) {
  const fcwResult = await pool.query<{
    final_id: string; country: string | null; product_space_id: string;
  }>('SELECT final_id, country, product_space_id FROM final_content_whitelists WHERE final_id = $1', [finalId]);
  const fcw = fcwResult.rows[0];
  if (!fcw) throw new AppError(404, `FCW ${finalId} not found`);
  const psResult = await pool.query<{ target_languages: unknown }>(
    'SELECT target_languages FROM product_spaces WHERE product_space_id = $1',
    [fcw.product_space_id],
  );
  const psTarget = psResult.rows[0]?.target_languages ?? null;
  const languages = await listLanguages(pool, false);
  const fromCatalog = languages
    .filter((lang) => {
      const markets = lang.markets as string[];
      if (!markets || markets.length === 0) return true;
      return fcw.country !== null && markets.includes(fcw.country);
    })
    .map((lang) => lang.code);
  let eligible = fromCatalog;
  if (Array.isArray(psTarget) && psTarget.length > 0) {
    const wanted = new Set(psTarget.map(String));
    eligible = fromCatalog.filter((code) => wanted.has(code));
  }
  return {
    final_id: finalId,
    country: fcw.country,
    ps_target_languages: psTarget,
    eligible,
  };
}

export async function listVideoSegments(pool: Pool, contentId: string) {
  const rows = await pool.query<{
    segment_id: string; content_id: string; seq: number; start_ms: number | null;
    end_ms: number | null; type: string; source_leaf: string | null; text: string;
    created_by: string | null; created_at: Date; updated_by: string | null; updated_at: Date | null;
  }>(
    `SELECT segment_id, content_id, seq, start_ms, end_ms, type, source_leaf,
            text, created_by, created_at, updated_by, updated_at
       FROM video_segments WHERE content_id = $1
      ORDER BY seq ASC, segment_id ASC`,
    [contentId],
  );
  return rows.rows.map((row) => ({
    segment_id: row.segment_id,
    content_id: row.content_id,
    seq: row.seq,
    start_ms: row.start_ms,
    end_ms: row.end_ms,
    type: row.type,
    source_leaf: row.source_leaf,
    text: row.text,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    updated_by: row.updated_by,
    updated_at: iso(row.updated_at),
  }));
}

export async function listVideoObjects(pool: Pool, contentId: string) {
  const rows = await pool.query<{
    object_id: string; content_id: string; bucket: string; object_key: string;
    size_bytes: number | null; content_type: string | null; source: string;
    created_by: string | null; created_at: Date;
  }>(
    `SELECT object_id, content_id, bucket, object_key, size_bytes,
            content_type, source, created_by, created_at
       FROM video_objects WHERE content_id = $1
      ORDER BY created_at ASC, object_id ASC`,
    [contentId],
  );
  return rows.rows.map((row) => ({
    object_id: row.object_id,
    content_id: row.content_id,
    bucket: row.bucket,
    object_key: row.object_key,
    size_bytes: row.size_bytes,
    content_type: row.content_type,
    source: row.source,
    created_by: row.created_by,
    created_at: iso(row.created_at),
  }));
}

interface VideoTaskRow {
  task_id: string; content_id: string; final_id: string; tenant_id: string;
  provider: string; model_code: string; mode: string; prompt: string;
  seconds: number; size: string; aspect_ratio: string; status: string;
  vendor_video_id: string | null; vendor_task_id: string | null; url: string | null;
  error: string | null; polls: number; created_by: string | null; created_at: Date;
  approved_by: string | null; approved_at: Date | null; last_polled_at: Date | null;
  finished_at: Date | null;
}

function videoTaskView(row: VideoTaskRow) {
  return {
    task_id: row.task_id,
    content_id: row.content_id,
    final_id: row.final_id,
    tenant_id: row.tenant_id,
    provider: row.provider,
    model_code: row.model_code,
    mode: row.mode,
    prompt: row.prompt,
    seconds: row.seconds,
    size: row.size,
    aspect_ratio: row.aspect_ratio,
    status: row.status,
    vendor_video_id: row.vendor_video_id,
    vendor_task_id: row.vendor_task_id,
    url: row.url,
    error: row.error,
    polls: row.polls,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    approved_by: row.approved_by,
    approved_at: iso(row.approved_at),
    last_polled_at: iso(row.last_polled_at),
    finished_at: iso(row.finished_at),
  };
}

const VIDEO_TASK_COLUMNS = `task_id, content_id, final_id, tenant_id, provider,
  model_code, mode, prompt, seconds, size, aspect_ratio, status,
  vendor_video_id, vendor_task_id, url, error, polls, created_by, created_at,
  approved_by, approved_at, last_polled_at, finished_at`;

export async function listVideoTasks(
  pool: Pool,
  filters: { content_id: string | null; status: string | null; limit: number },
) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters.content_id) {
    params.push(filters.content_id);
    where.push(`content_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  params.push(Math.max(1, Math.min(filters.limit, 500)));
  const rows = await pool.query<VideoTaskRow>(
    `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC
      LIMIT $${params.length}`,
    params,
  );
  return rows.rows.map(videoTaskView);
}

export async function getVideoTask(pool: Pool, taskId: string) {
  const result = await pool.query<VideoTaskRow>(
    `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1`,
    [taskId],
  );
  const row = result.rows[0];
  return row ? videoTaskView(row) : null;
}


export async function requireContentMachineKey(pool: Pool, authorization: string | undefined) {
  const token = parseBearer(authorization ?? null);
  const key = token ? await verifyAgentKey(pool, token) : null;
  if (!key) throw new AppError(401, 'invalid or revoked agent API key');
  return key;
}

interface LegacyContentCandidateRow {
  candidate_id: string;
  product_id: string;
  channel: string;
  content_type: string;
  body: unknown;
  evidence_refs: unknown;
  status: string;
  final_body: unknown;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date | null;
}

const LEGACY_CANDIDATE_COLUMNS = `candidate_id, product_id, channel, content_type, body,
  evidence_refs, status, final_body, review_note, reviewed_by, reviewed_at, created_at`;

function legacyCandidateView(row: LegacyContentCandidateRow) {
  return {
    candidate_id: row.candidate_id,
    product_id: row.product_id,
    channel: row.channel,
    content_type: row.content_type,
    body: row.body,
    evidence_refs: Array.isArray(row.evidence_refs) ? row.evidence_refs : [],
    status: row.status,
    final_body: row.final_body,
    review_note: row.review_note,
    reviewed_by: row.reviewed_by,
    reviewed_at: iso(row.reviewed_at),
    created_at: iso(row.created_at),
  };
}

export async function listLegacyContentCandidates(pool: Pool, query: Record<string, unknown>) {
  const where: string[] = [];
  const params: unknown[] = [];
  for (const key of ['status', 'product_id', 'channel'] as const) {
    const raw = query[key];
    if (raw !== undefined) {
      if (typeof raw !== 'string') throw new AppError(422, `${key}: invalid value`);
      params.push(raw);
      where.push(`${key} = $${params.length}`);
    }
  }
  const rows = await pool.query<LegacyContentCandidateRow>(
    `SELECT ${LEGACY_CANDIDATE_COLUMNS} FROM content_candidates
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC`,
    params,
  );
  return { candidates: rows.rows.map(legacyCandidateView) };
}

export async function getLegacyContentCandidate(pool: Pool, candidateId: string) {
  const result = await pool.query<LegacyContentCandidateRow>(
    `SELECT ${LEGACY_CANDIDATE_COLUMNS} FROM content_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'content candidate not found');
  return legacyCandidateView(row);
}

function collectInputTexts(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const nested of value) collectInputTexts(nested, out);
  } else if (value && typeof value === 'object') {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      collectInputTexts(nested, out);
    }
  }
}

export async function submitLegacyContentCandidate(
  pool: Pool,
  body: {
    product_id: string;
    channel: string;
    content_type: string;
    inputs: Record<string, unknown>;
    constraints: {
      wordlist: string[];
      banned: string[];
      brand: string[];
      locale?: string | null | undefined;
    };
    idempotency_key?: string | null | undefined;
    locale?: string | null | undefined;
    actor: { id: string; roles: string[] };
  },
) {
  const idempotencyKey = body.idempotency_key ?? null;
  if (idempotencyKey !== null) {
    const existing = await pool.query<LegacyContentCandidateRow>(
      `SELECT ${LEGACY_CANDIDATE_COLUMNS} FROM content_candidates WHERE idempotency_key = $1`,
      [idempotencyKey],
    );
    if (existing.rows[0]) return legacyCandidateView(existing.rows[0]);
  }
  const texts: string[] = [];
  collectInputTexts(body.inputs, texts);
  for (const banned of body.constraints.banned) {
    if (!banned) continue;
    for (const text of texts) {
      if (text.includes(banned)) {
        throw new AppError(422, `content input hits banned word: '${banned}'`);
      }
    }
  }
  const title = Object.prototype.hasOwnProperty.call(body.inputs, 'title')
    ? body.inputs.title
    : body.product_id;
  const producedBody: Record<string, unknown> = {
    content_type: body.content_type,
    channel: body.channel,
    product_id: body.product_id,
    title,
    text: `[deterministic] ${body.content_type} for ${body.product_id} on ${body.channel}`,
    inputs: body.inputs,
  };
  const candidateId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<LegacyContentCandidateRow>(
      `INSERT INTO content_candidates
         (candidate_id, product_id, channel, content_type, body, evidence_refs,
          status, idempotency_key)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, 'pending_review', $7)
       RETURNING ${LEGACY_CANDIDATE_COLUMNS}`,
      [
        candidateId,
        body.product_id,
        body.channel,
        body.content_type,
        JSON.stringify(producedBody),
        JSON.stringify(['content-base:deterministic-assembly']),
        idempotencyKey,
      ],
    );
    await appendAudit(client, {
      tenantId: 'default',
      actorId: body.actor.id,
      actorRoles: null,
      via: 'declared',
      action: 'content_base.candidate_submitted',
      entityType: 'content_candidate',
      entityId: candidateId,
      detail: {
        product_id: body.product_id,
        channel: body.channel,
        content_type: body.content_type,
      },
    });
    await client.query('COMMIT');
    return legacyCandidateView(result.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK');
    const code = (error as { code?: string }).code;
    if (code === '23505' && idempotencyKey !== null) {
      const existing = await pool.query<LegacyContentCandidateRow>(
        `SELECT ${LEGACY_CANDIDATE_COLUMNS} FROM content_candidates WHERE idempotency_key = $1`,
        [idempotencyKey],
      );
      if (existing.rows[0]) return legacyCandidateView(existing.rows[0]);
    }
    throw error;
  } finally {
    client.release();
  }
}

function extractScriptStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    if (value.trim()) out.push(value);
  } else if (Array.isArray(value)) {
    for (const child of value) extractScriptStrings(child, out);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) {
      extractScriptStrings(child, out);
    }
  }
}

function scriptEmpty(contentId: string, detail: string, finalId: string | null = null) {
  return {
    content_id: contentId,
    final_id: finalId,
    text_present: false,
    detail,
    text_length: 0,
    status: null,
    block_required: false,
    bans: [],
    downgrades: [],
  };
}

export async function scriptRecheck(pool: Pool, contentId: string) {
  const contentRes = await pool.query<{
    content_id: string; final_id: string | null; product_space_id: string; country: string | null;
  }>(
    'SELECT content_id, final_id, product_space_id, country FROM content_products WHERE content_id = $1',
    [contentId],
  );
  const content = contentRes.rows[0];
  if (!content) throw new AppError(404, `content not found: ${contentId}`);
  if (!content.final_id) return scriptEmpty(contentId, 'not_issued');
  const fcwRes = await pool.query<{ cep_package_id: string | null }>(
    'SELECT cep_package_id FROM final_content_whitelists WHERE final_id = $1',
    [content.final_id],
  );
  if (!fcwRes.rows[0]) return scriptEmpty(contentId, 'fcw_missing', content.final_id);
  const packageId = fcwRes.rows[0].cep_package_id;
  if (!packageId) return scriptEmpty(contentId, 'no_script_payload', content.final_id);
  const pkgRes = await pool.query<{ payload: unknown }>(
    'SELECT payload FROM packages WHERE package_id = $1',
    [packageId],
  );
  const payload = pkgRes.rows[0]?.payload;
  if (!payload || typeof payload !== 'object') {
    return scriptEmpty(contentId, 'no_script_payload', content.final_id);
  }
  const strings: string[] = [];
  extractScriptStrings(payload, strings);
  const textBlob = strings.join('\n');
  if (!textBlob.trim()) return scriptEmpty(contentId, 'no_script_text', content.final_id);
  const psRes = await pool.query<{ industry_tag: string | null }>(
    'SELECT industry_tag FROM product_spaces WHERE product_space_id = $1',
    [content.product_space_id],
  );
  const industry = psRes.rows[0]?.industry_tag ?? null;
  const now = new Date();
  const entries = (await activeWordlistEntries(pool, industry, now)).filter(
    (e) => e.country === null || e.country === content.country,
  );
  const result = evaluateCcr(entries, textBlob);
  return {
    content_id: contentId,
    final_id: content.final_id,
    text_present: true,
    text_length: textBlob.length,
    status: result.status,
    block_required: result.block_required,
    bans: result.bans,
    downgrades: result.downgrades,
  };
}

export async function reviewLegacyContentCandidate(
  pool: Pool,
  candidateId: string,
  body: { decision: 'confirmed' | 'modified' | 'rejected'; final_body?: Record<string, unknown> | null | undefined; note?: string | null | undefined; actor: { id: string; roles: string[] } },
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<LegacyContentCandidateRow>(
      `SELECT ${LEGACY_CANDIDATE_COLUMNS} FROM content_candidates WHERE candidate_id = $1 FOR UPDATE`,
      [candidateId],
    );
    const row = result.rows[0];
    if (!row) throw new AppError(404, 'content candidate not found');
    if (row.status !== 'pending_review') {
      throw new AppError(409, `candidate is ${row.status}, only pending_review accepts decisions`);
    }
    if (body.decision === 'modified' && body.final_body == null) {
      throw new AppError(422, 'decision=modified requires a replacement final_body');
    }
    const finalBody = body.decision === 'modified' ? body.final_body : body.decision === 'confirmed' ? row.body : null;
    const updated = await client.query<LegacyContentCandidateRow>(
      `UPDATE content_candidates
          SET status = $2, final_body = $3::jsonb, review_note = $4, reviewed_by = $5, reviewed_at = now()
        WHERE candidate_id = $1
        RETURNING ${LEGACY_CANDIDATE_COLUMNS}`,
      [candidateId, body.decision, finalBody == null ? null : JSON.stringify(finalBody), body.note ?? null, body.actor.id],
    );
    await appendAudit(client, {
      tenantId: 'default',
      actorId: body.actor.id,
      actorRoles: null,
      via: 'declared',
      action: `content_base.candidate_${body.decision}`,
      entityType: 'content_candidate',
      entityId: candidateId,
      detail: { note: body.note ?? null },
    });
    await client.query('COMMIT');
    return legacyCandidateView(updated.rows[0]!);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function decideContent(
  pool: Pool,
  contentId: string,
  tenantId: string,
  decision: 'approve' | 'reject',
  reason: string | null | undefined,
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{ status: string }>(
      'SELECT status FROM content_products WHERE content_id = $1 AND tenant_id = $2 FOR UPDATE',
      [contentId, tenantId],
    );
    const row = found.rows[0];
    if (!row) throw new AppError(404, 'content not found');
    if (decision === 'reject' && (!reason || !reason.trim())) {
      throw new AppError(422, 'reject requires a non-empty reason');
    }
    if (row.status !== 'review') {
      throw new AppError(409, 'content state does not allow this operation');
    }
    if (decision === 'approve') {
      await client.query(
        "UPDATE content_products SET status = 'ready_for_publish', updated_at = now() WHERE content_id = $1",
        [contentId],
      );
    } else {
      await client.query(
        "UPDATE content_products SET status = 'rejected', reject_reason = $2, updated_at = now() WHERE content_id = $1",
        [contentId, reason],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  const updated = await getContent(pool, contentId, tenantId);
  if (!updated) throw new AppError(404, 'content not found');
  return updated.view;
}

export async function discardContent(
  pool: Pool,
  contentId: string,
  reason: string,
  actor: { id: string; roles: string[] },
  via: 'staff_token' | 'declared',
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{ status: string; final_id: string; language: string; kind: string; tenant_id: string }>(
      'SELECT status, final_id, language, kind, tenant_id FROM content_products WHERE content_id = $1 FOR UPDATE',
      [contentId],
    );
    const row = found.rows[0];
    if (!row) throw new AppError(404, 'content not found');
    if (!['review', 'revising', 'rejected'].includes(row.status)) {
      throw new AppError(409, 'content state does not allow discard');
    }
    if (!reason || !reason.trim()) throw new AppError(422, 'discard requires a non-empty reason');
    await client.query(
      "UPDATE content_products SET status = 'discarded', discard_reason = $2, updated_at = now() WHERE content_id = $1",
      [contentId, reason],
    );
    await appendAudit(client, {
      tenantId: row.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'content.discarded',
      entityType: 'content_product',
      entityId: contentId,
      detail: { final_id: row.final_id, language: row.language, kind: row.kind, reason },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  const updated = await getContent(pool, contentId);
  if (!updated) throw new AppError(404, 'content not found');
  return updated.view;
}

export async function setContentPublishInfo(
  pool: Pool,
  contentId: string,
  input: { url: string; platform_post_id?: string | null | undefined },
  actor: { id: string; roles: string[] },
  via: 'staff_token' | 'declared',
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{
      status: string; final_id: string; language: string; kind: string; tenant_id: string;
      published_at: Date | null; platform_post_id: string | null;
    }>(
      `SELECT status, final_id, language, kind, tenant_id, published_at, platform_post_id
         FROM content_products WHERE content_id = $1 FOR UPDATE`,
      [contentId],
    );
    const row = found.rows[0];
    if (!row) throw new AppError(404, 'content not found');
    if (row.status !== 'ready_for_publish') {
      throw new AppError(409, 'publish info only accepted for ready-to-publish content');
    }
    if (!input.url || !input.url.trim()) throw new AppError(422, 'publish url must not be empty');
    const url = input.url.trim();
    const postId = input.platform_post_id === undefined ? row.platform_post_id
      : input.platform_post_id === null ? null
      : input.platform_post_id.trim() || null;
    await client.query(
      `UPDATE content_products
          SET published_url = $2, platform_post_id = $3,
              published_at = COALESCE(published_at, now()), updated_at = now()
        WHERE content_id = $1`,
      [contentId, url, postId],
    );
    await appendAudit(client, {
      tenantId: row.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'content.publish_info_set',
      entityType: 'content_product',
      entityId: contentId,
      detail: { final_id: row.final_id, language: row.language, kind: row.kind, url, platform_post_id: postId },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  const updated = await getContent(pool, contentId);
  if (!updated) throw new AppError(404, 'content not found');
  return updated.view;
}

export async function rejectVideoGenerationTask(
  pool: Pool,
  taskId: string,
  reason: string,
  actor: { id: string; roles: string[] },
  via: 'staff_token' | 'declared',
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{ status: string; content_id: string; tenant_id: string }>(
      'SELECT status, content_id, tenant_id FROM video_generation_tasks WHERE task_id = $1 FOR UPDATE',
      [taskId],
    );
    const task = found.rows[0];
    if (!task) throw new AppError(404, taskId);
    if (task.status !== 'pending_approval') {
      throw new AppError(409, `task ${taskId} is ${task.status}, expected pending_approval`);
    }
    if (!reason || !reason.trim()) throw new AppError(422, 'reason is required');
    const trimmed = reason.trim().slice(0, 2000);
    await client.query(
      `UPDATE video_generation_tasks
          SET status = 'rejected', error = $2, updated_at = now(), finished_at = now()
        WHERE task_id = $1`,
      [taskId, trimmed],
    );
    await appendAudit(client, {
      tenantId: task.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'video_task.reject',
      entityType: 'video_generation_task',
      entityId: taskId,
      detail: { content_id: task.content_id, reason: trimmed },
    });
    const updated = await client.query<VideoTaskRow>(
      `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1`,
      [taskId],
    );
    await client.query('COMMIT');
    return videoTaskView(updated.rows[0]!);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function attachVideoTaskToContent(
  pool: Pool,
  taskId: string,
  actor: { id: string; roles: string[] },
  via: 'staff_token' | 'declared',
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{
      status: string; url: string | null; content_id: string; final_id: string; tenant_id: string;
    }>(
      `SELECT status, url, content_id, final_id, tenant_id
         FROM video_generation_tasks WHERE task_id = $1 FOR UPDATE`,
      [taskId],
    );
    const task = found.rows[0];
    if (!task) throw new AppError(404, taskId);
    if (task.status !== 'completed' || !task.url) {
      throw new AppError(
        409,
        `only a completed task with a url can be attached to content, current status=${task.status}`,
      );
    }
    const contentResult = await client.query<{ body: string | null }>(
      'SELECT body FROM content_products WHERE content_id = $1 FOR UPDATE',
      [task.content_id],
    );
    const content = contentResult.rows[0];
    if (!content) throw new AppError(409, `content ${task.content_id} not found for attach`);
    if (content.body !== task.url) {
      await client.query(
        'UPDATE content_products SET body = $2, updated_at = now() WHERE content_id = $1',
        [task.content_id, task.url],
      );
      await appendAudit(client, {
        tenantId: task.tenant_id,
        actorId: actor.id,
        actorRoles: actor.roles,
        via,
        action: 'video_task.attached_to_content',
        entityType: 'video_generation_task',
        entityId: taskId,
        detail: {
          content_id: task.content_id,
          final_id: task.final_id,
          before_body: content.body,
          url: task.url,
        },
      });
    }
    const updated = await client.query<VideoTaskRow>(
      `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1`,
      [taskId],
    );
    await client.query('COMMIT');
    return videoTaskView(updated.rows[0]!);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function reviseContent(pool: Pool, contentId: string, tenantId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{ status: string; regenerate_count: number }>(
      'SELECT status, regenerate_count FROM content_products WHERE content_id = $1 AND tenant_id = $2 FOR UPDATE',
      [contentId, tenantId],
    );
    const row = found.rows[0];
    if (!row) throw new AppError(404, 'content not found');
    const limitResult = await client.query<{ value: unknown }>(
      "SELECT value FROM config_items WHERE key = 'content.regen_limit'",
      [],
    );
    const parsed = limitResult.rows[0] ? Number(limitResult.rows[0].value) : 3;
    const limit = Number.isFinite(parsed) ? Math.trunc(parsed) : 3;
    if (row.status !== 'review' || row.regenerate_count >= limit) {
      throw new AppError(422, 'regenerate cap reached; reject or escalate to manual');
    }
    await client.query(
      "UPDATE content_products SET status = 'revising', updated_at = now() WHERE content_id = $1",
      [contentId],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  const updated = await getContent(pool, contentId, tenantId);
  if (!updated) throw new AppError(404, 'content not found');
  return updated.view;
}

export async function createVideoGenerationTask(
  pool: Pool,
  contentId: string,
  input: { mode: string; prompt: string; seconds: number; size: string; aspect_ratio: string },
  actor: { id: string; roles: string[] },
  via: 'staff_token' | 'declared',
  options: { videoRealEnabled: boolean },
) {
  const { resolveVideoRoute } = await import('./model_registry/gateway.js');
  if (!options.videoRealEnabled) throw new AppError(409, 'real video generation is disabled');
  const modes = ['text', 'keyframe', 'reference'];
  const sizes = ['720P', '1080P', '1K', '2K'];
  const ratios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
  if (!modes.includes(input.mode)) throw new AppError(422, `mode must be one of ${modes.join(', ')}`);
  if (!Number.isInteger(input.seconds)) throw new AppError(422, 'seconds must be an integer');
  if (input.seconds < 4 || input.seconds > 12) throw new AppError(422, 'seconds must be between 4 and 12');
  if (!sizes.includes(input.size)) throw new AppError(422, `size must be one of ${sizes.join(', ')}`);
  if (!ratios.includes(input.aspect_ratio)) throw new AppError(422, `aspect_ratio must be one of ${ratios.join(', ')}`);
  if (!input.prompt || !input.prompt.trim()) throw new AppError(422, 'prompt must not be empty');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const contentResult = await client.query<{ content_id: string; final_id: string | null; tenant_id: string }>(
      'SELECT content_id, final_id, tenant_id FROM content_products WHERE content_id = $1',
      [contentId],
    );
    const content = contentResult.rows[0];
    if (!content) throw new AppError(404, `content not found: ${contentId}`);
    if (!content.final_id) {
      throw new AppError(422, 'content has no final_id; issue the FCW before generating video');
    }
    const route = await resolveVideoRoute(client);
    const taskId = randomUUID();
    try {
      await client.query(
        `INSERT INTO video_generation_tasks
           (task_id, content_id, final_id, tenant_id, provider, model_code, mode, prompt,
            seconds, size, aspect_ratio, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending_approval', $12)`,
        [
          taskId, content.content_id, content.final_id, content.tenant_id, route.provider,
          route.model_code, input.mode, input.prompt.trim(), input.seconds, input.size,
          input.aspect_ratio, actor.id,
        ],
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new AppError(409, `content ${contentId} already has an open video generation task`);
      }
      throw error;
    }
    await appendAudit(client, {
      tenantId: content.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'video_task.create',
      entityType: 'video_generation_task',
      entityId: taskId,
      detail: {
        content_id: content.content_id,
        final_id: content.final_id,
        mode: input.mode,
        seconds: input.seconds,
        size: input.size,
        aspect_ratio: input.aspect_ratio,
        model_code: route.model_code,
      },
    });
    const inserted = await client.query<VideoTaskRow>(
      `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1`,
      [taskId],
    );
    await client.query('COMMIT');
    return videoTaskView(inserted.rows[0]!);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

interface VideoTaskActionRow extends VideoTaskRow {
  approved_at: Date | null;
}

function videoTaskErrorDetail(err: unknown): string {
  if (err instanceof AppError) return typeof err.detail === 'string' ? err.detail : JSON.stringify(err.detail);
  return err instanceof Error ? err.message : String(err);
}

async function finalizeFailedVideoTask(
  client: import('pg').PoolClient,
  task: VideoTaskActionRow,
  error: string,
  vendorStatus: string,
  actorRoles: string[],
  by: string,
  via: 'staff_token' | 'declared',
) {
  const finalError = error.slice(0, 1000);
  const status = vendorStatus === 'timed_out' ? 'timed_out' : 'failed';
  await client.query(
    `UPDATE video_generation_tasks
        SET status = $2, error = $3, finished_at = now(), updated_at = now()
      WHERE task_id = $1`,
    [task.task_id, status, finalError],
  );
  await client.query(
    `INSERT INTO ops_todos
       (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role, detail, due_at, created_at)
     VALUES (gen_random_uuid(), $1, 'video_generation_failed', 'video_generation_task', $2,
             'open', 'operations', $3::jsonb, now() + interval '1 day', now())`,
    [
      task.tenant_id,
      task.task_id,
      JSON.stringify({
        content_id: task.content_id,
        final_id: task.final_id,
        reason: finalError,
        vendor_status: vendorStatus,
        seconds: task.seconds,
        next_step: '人工核实供应商侧队列/额度后再新建一次生成任务（系统不自动重投）',
      }),
    ],
  );
  await appendAudit(client, {
    tenantId: task.tenant_id, actorId: by, actorRoles, via,
    action: 'video_task.failed', entityType: 'video_generation_task', entityId: task.task_id,
    detail: { content_id: task.content_id, reason: finalError, status },
  });
  await appendAudit(client, {
    tenantId: task.tenant_id, actorId: by, actorRoles, via,
    action: 'video_task.todo_opened', entityType: 'video_generation_task', entityId: task.task_id,
    detail: { todo_type: 'video_generation_failed', vendor_status: vendorStatus },
  });
}

export async function approveVideoGenerationTask(
  pool: Pool,
  taskId: string,
  actor: { id: string; roles: string[] },
  via: 'staff_token' | 'declared',
  options: { videoRealEnabled: boolean; videoFetch?: typeof fetch },
) {
  const { resolveVideoRoute } = await import('./model_registry/gateway.js');
  const { submitVideoTask } = await import('./model_registry/video_drivers.js');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<VideoTaskActionRow>(
      `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1 FOR UPDATE`,
      [taskId],
    );
    const task = found.rows[0];
    if (!task) throw new AppError(404, taskId);
    if (task.status !== 'pending_approval') {
      throw new AppError(409, `task ${taskId} is ${task.status}, expected pending_approval`);
    }
    if (!options.videoRealEnabled) throw new AppError(409, 'real video generation is disabled');
    const capRow = await client.query<{ value: unknown }>(
      `SELECT value FROM config_items WHERE key = 'content.video_real_daily_seconds_cap'`,
    );
    const capValue = capRow.rows[0] ? Number(capRow.rows[0].value) : 120;
    const cap = Number.isFinite(capValue) ? Math.trunc(capValue) : 120;
    const usedRow = await client.query<{ used: number }>(
      `SELECT COALESCE(SUM(seconds), 0)::int AS used FROM video_generation_tasks
        WHERE approved_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
    );
    const used = usedRow.rows[0]?.used ?? 0;
    if (used >= cap) throw new AppError(409, `daily video seconds cap reached (${used}/${cap}s)`);

    let route;
    try {
      route = await resolveVideoRoute(client);
    } catch (err) {
      await finalizeFailedVideoTask(
        client, task, `route unresolved: ${videoTaskErrorDetail(err)}`, 'route_error',
        actor.roles, actor.id, via,
      );
      const updated = await client.query<VideoTaskRow>(
        `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1`, [taskId],
      );
      await client.query('COMMIT');
      return videoTaskView(updated.rows[0]!);
    }
    try {
      const submission = await submitVideoTask({
        provider: route.provider, model_code: route.model_code, api_key: route.api_key,
        base_url: route.base_url, prompt: task.prompt, mode: task.mode, seconds: task.seconds,
        size: task.size, aspect_ratio: task.aspect_ratio,
        ...(options.videoFetch ? { fetchImpl: options.videoFetch } : {}),
      });
      await client.query(
        `UPDATE video_generation_tasks
            SET status = 'submitted', provider = $2, model_code = $3, vendor_video_id = $4,
                vendor_task_id = $5, approved_by = $6, approved_at = now(), last_polled_at = NULL,
                error = NULL, polls = 0, updated_at = now()
          WHERE task_id = $1`,
        [taskId, route.provider, route.model_code, submission.video_id, submission.task_id, actor.id],
      );
      await appendAudit(client, {
        tenantId: task.tenant_id, actorId: actor.id, actorRoles: actor.roles, via,
        action: 'video_task.approve', entityType: 'video_generation_task', entityId: taskId,
        detail: {
          content_id: task.content_id, vendor_video_id: submission.video_id,
          seconds: task.seconds, model_code: route.model_code,
        },
      });
    } catch (err) {
      await finalizeFailedVideoTask(
        client, task, videoTaskErrorDetail(err), 'submit_error', actor.roles, actor.id, via,
      );
    }
    const updated = await client.query<VideoTaskRow>(
      `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1`, [taskId],
    );
    await client.query('COMMIT');
    return videoTaskView(updated.rows[0]!);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function syncVideoGenerationTask(
  pool: Pool,
  taskId: string,
  actor: { id: string; roles: string[] },
  via: 'staff_token' | 'declared',
  options: { videoRealEnabled: boolean; videoFetch?: typeof fetch },
) {
  const { resolveVideoRoute } = await import('./model_registry/gateway.js');
  const { pollVideoTask } = await import('./model_registry/video_drivers.js');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<VideoTaskActionRow>(
      `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1 FOR UPDATE`,
      [taskId],
    );
    const task = found.rows[0];
    if (!task) throw new AppError(404, taskId);
    if (task.status !== 'submitted') {
      throw new AppError(409, `task ${taskId} is ${task.status}, expected submitted`);
    }
    if (!options.videoRealEnabled) throw new AppError(409, 'real video generation is disabled');
    let route;
    try {
      route = await resolveVideoRoute(client);
    } catch (err) {
      await finalizeFailedVideoTask(
        client, task, `route unresolved: ${videoTaskErrorDetail(err)}`, 'route_error',
        actor.roles, actor.id, via,
      );
      const updated = await client.query<VideoTaskRow>(
        `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1`, [taskId],
      );
      await client.query('COMMIT');
      return videoTaskView(updated.rows[0]!);
    }
    try {
      const result = await pollVideoTask({
        provider: route.provider, model_code: route.model_code, api_key: route.api_key,
        base_url: route.base_url, video_id: task.vendor_video_id ?? '',
        ...(options.videoFetch ? { fetchImpl: options.videoFetch } : {}),
      });
      const polls = task.polls + 1;
      if (!result.done) {
        await client.query(
          `UPDATE video_generation_tasks
              SET polls = $2, last_polled_at = now(), error = NULL, updated_at = now()
            WHERE task_id = $1`,
          [taskId, polls],
        );
      } else if (result.succeeded) {
        await client.query(
          `UPDATE video_generation_tasks
              SET status = 'completed', url = $2, error = NULL, polls = $3,
                  last_polled_at = now(), finished_at = now(), updated_at = now()
            WHERE task_id = $1`,
          [taskId, result.url, polls],
        );
        await appendAudit(client, {
          tenantId: task.tenant_id, actorId: actor.id, actorRoles: actor.roles, via,
          action: 'video_task.completed', entityType: 'video_generation_task', entityId: taskId,
          detail: { content_id: task.content_id, url: result.url, polls },
        });
      } else {
        await client.query('UPDATE video_generation_tasks SET polls = $2, last_polled_at = now() WHERE task_id = $1', [taskId, polls]);
        await finalizeFailedVideoTask(
          client, task, result.error || `vendor status '${result.vendor_status}'`,
          result.vendor_status, actor.roles, actor.id, via,
        );
      }
    } catch (err) {
      await client.query(
        `UPDATE video_generation_tasks
            SET polls = polls + 1, last_polled_at = now(), error = $2, updated_at = now()
          WHERE task_id = $1`,
        [taskId, videoTaskErrorDetail(err).slice(0, 1000)],
      );
    }
    const updated = await client.query<VideoTaskRow>(
      `SELECT ${VIDEO_TASK_COLUMNS} FROM video_generation_tasks WHERE task_id = $1`, [taskId],
    );
    await client.query('COMMIT');
    return videoTaskView(updated.rows[0]!);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
