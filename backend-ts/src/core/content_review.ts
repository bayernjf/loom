import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit } from './audit.js';
import { activeWordlistEntries, evaluateCcr } from './compliance_read.js';
import { getContent } from './content_read.js';
import { invokeSyntheticScene } from './model_registry/synthetic_invoke.js';

const CLAIM_WORDS = ['保证', '根治', '100%', '百分百', '绝对', '第一', '唯一', '零风险', '无副作用', '永久', '包治'];
const LEAD_WORDS = ['电话', '手机号', '微信', '加v', '私信', '邮箱', '二维码', '扫码', '联系我'];
const CTA_WORDS = ['立即购买', '马上抢', '下单', '预约', '领取', '报名', '咨询', '购买', '点击'];
const URL_RE = /https?:\/\/[^\s"'<>）)】]+/g;
const RULES_VERSION = 'v0.1-engineering';
const CN_MARKETS = new Set(['CN', 'cn', 'ZH', 'zh']);
const EU_MARKETS = new Set(['DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'AT', 'IE', 'PT', 'FI', 'SE', 'DK', 'PL']);
const SYSTEM_ACTOR_ID = 'system:llm-gateway';
const WF_10 = 'WF-10';

interface ReviewContent {
  content_id: string; tenant_id: string; product_space_id: string; final_id: string | null;
  goal: string; kind: string; language: string; country: string | null; body: string | null;
}

function scanWords(body: string, words: string[]): string[] {
  const haystack = body.toLowerCase();
  return words.filter((word) => haystack.includes(word.toLowerCase()));
}

function expectedStructParts(struct: string): number {
  const parts = struct.split(/[-/→>]/).map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 ? parts.length : 3;
}

function countryRuleSet(country: string | null): string {
  if (country && CN_MARKETS.has(country)) return 'CN';
  if (country && EU_MARKETS.has(country)) return 'EU';
  return 'generic';
}

function errName(error: unknown): string {
  if (error instanceof AppError) {
    if (error.statusCode === 422) return 'ModelConfigError';
    if (error.statusCode === 409) return 'ModelUnavailable';
    return 'GenerationUpstreamError';
  }
  return error instanceof Error ? error.name : 'Error';
}

async function runSemanticCheck(client: PoolClient, content: ReviewContent): Promise<Record<string, unknown>> {
  let invocation;
  try {
    invocation = await invokeSyntheticScene(client, 'ARTICLE-SEMANTIC-CHECK', {
      body: content.body ?? '', language: content.language,
      _final_id: content.final_id, _goal: content.goal,
    });
  } catch (error) {
    const reason = errName(error);
    await appendAudit(client, {
      tenantId: content.tenant_id, actorId: SYSTEM_ACTOR_ID, actorRoles: [], via: 'declared',
      action: 'content.semantic_unavailable', entityType: 'content_product', entityId: content.content_id,
      detail: { final_id: content.final_id, reason },
    });
    return { checked: false, findings: [], error: reason };
  }
  const rawFindings = Array.isArray(invocation.output.findings) ? invocation.output.findings : [];
  const findings = rawFindings.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    if (typeof record.code !== 'string' || !record.code.trim()) return [];
    const kept: Record<string, unknown> = { code: record.code.trim() };
    if (typeof record.message === 'string') kept.message = record.message;
    if (typeof record.excerpt === 'string') kept.excerpt = record.excerpt;
    return [kept];
  });
  await client.query(
    `INSERT INTO skill_runs
       (run_id, skill_id, wf_id, tenant_id, product_space_id, intake_id, status, source,
        input, output, input_tokens, output_tokens, model_id, input_cost, output_cost,
        currency_code, confidence, created_by)
     VALUES ($1, 'ARTICLE-SEMANTIC-CHECK', $2, $3, $4, NULL, 'succeeded', 'llm_auto',
             $5::jsonb, $6::jsonb, 0, 0, $7, 0, 0, NULL, NULL, $8)`,
    [
      randomUUID(), WF_10, content.tenant_id, content.product_space_id,
      JSON.stringify({ final_id: content.final_id, kind: content.kind, language: content.language }),
      JSON.stringify({ findings, parse_error: null }), invocation.model_id, SYSTEM_ACTOR_ID,
    ],
  );
  await appendAudit(client, {
    tenantId: content.tenant_id, actorId: SYSTEM_ACTOR_ID, actorRoles: [], via: 'declared',
    action: 'content.semantic_checked', entityType: 'content_product', entityId: content.content_id,
    detail: { final_id: content.final_id, findings: findings.length, model_id: invocation.model_id },
  });
  return { checked: true, findings };
}

async function runConstructionAndCountry(
  client: PoolClient,
  content: ReviewContent,
  reviewHits: Record<string, unknown>,
): Promise<{ construction: Record<string, unknown>; country_rules: Record<string, unknown> }> {
  if (!content.final_id) {
    const missing = { checked: false, error: 'fcw_missing' };
    return { construction: missing, country_rules: { ...missing } };
  }
  const fcwResult = await client.query<{
    cstp_package_id: string | null; cep_package_id: string | null; pws_id: string | null;
  }>(
    `SELECT cstp_package_id, cep_package_id, pws_id
       FROM final_content_whitelists WHERE final_id = $1`,
    [content.final_id],
  );
  const fcw = fcwResult.rows[0];
  if (!fcw) {
    const missing = { checked: false, error: 'fcw_missing' };
    return { construction: missing, country_rules: { ...missing } };
  }
  const body = content.body ?? '';
  const hits: Array<Record<string, unknown>> = [];
  for (const item of (reviewHits.downgrades as Array<Record<string, unknown>> | undefined) ?? []) {
    const word = String(item.word ?? '').trim();
    if (word && body.toLowerCase().includes(word.toLowerCase())) {
      hits.push({ code: 'downgrade_not_applied', word, entry_id: item.entry_id ?? null });
    }
  }
  let struct: unknown = null;
  if (fcw.cstp_package_id) {
    const pkg = await client.query<{ payload: unknown }>('SELECT payload FROM packages WHERE package_id = $1', [fcw.cstp_package_id]);
    const payload = pkg.rows[0]?.payload;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) struct = (payload as Record<string, unknown>).struct ?? null;
  }
  const paragraphs = body.split('\n').map((line) => line.trim()).filter(Boolean);
  const structure: Record<string, unknown> = { expected: struct, paragraphs: paragraphs.length, satisfied: null };
  if (typeof struct === 'string' && struct.trim()) {
    const satisfied = paragraphs.length >= expectedStructParts(struct);
    structure.satisfied = satisfied;
    if (!satisfied) hits.push({ code: 'structure_not_applied', expected: struct, paragraphs: paragraphs.length });
  }
  let atomText = '';
  if (fcw.pws_id) {
    const pws = await client.query<{ snapshot: unknown }>('SELECT snapshot FROM pws_snapshots WHERE pws_id = $1', [fcw.pws_id]);
    const snapshot = pws.rows[0]?.snapshot;
    if (snapshot && typeof snapshot === 'object') {
      const atoms = (snapshot as { atoms?: unknown }).atoms;
      if (Array.isArray(atoms)) {
        atomText = atoms.flatMap((atom) => {
          if (!atom || typeof atom !== 'object') return [];
          const record = atom as Record<string, unknown>;
          const aliases = Array.isArray(record.aliases) ? record.aliases.map(String).join(' ') : String(record.aliases ?? '');
          return [`${String(record.content ?? '')} ${aliases}`];
        }).join(' ');
      }
    }
  }
  const claims: Array<{ word: string; matched_in_pws: boolean }> = [];
  for (const word of scanWords(body, CLAIM_WORDS)) {
    const matched = atomText.toLowerCase().includes(word.toLowerCase());
    claims.push({ word, matched_in_pws: matched });
    if (!matched) hits.push({ code: 'unverified_claim', word });
  }
  const construction = {
    checked: true, rules_version: RULES_VERSION, hits, structure, claims,
    unchecked: ['tone', 'perspective', 'explicit', 'soften'],
  };

  const ruleSet = countryRuleSet(content.country);
  const countryHits: Array<Record<string, unknown>> = [];
  const urls = body.match(URL_RE) ?? [];
  if (urls.length && ruleSet === 'CN') countryHits.push({ code: 'outbound_link', urls });
  const leadWords = scanWords(body, LEAD_WORDS);
  if (leadWords.length && (ruleSet === 'CN' || ruleSet === 'EU')) {
    countryHits.push({
      code: 'lead_capture_notice', words: leadWords,
      notice: ruleSet === 'CN' ? '收集个人信息需按个保法告知' : 'lead capture requires GDPR notice',
    });
  }
  let ctaSpec: unknown = null;
  if (fcw.cep_package_id) {
    const pkg = await client.query<{ payload: unknown }>('SELECT payload FROM packages WHERE package_id = $1', [fcw.cep_package_id]);
    const payload = pkg.rows[0]?.payload;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) ctaSpec = (payload as Record<string, unknown>).cta ?? null;
  }
  const ctaWords = scanWords(body, CTA_WORDS);
  if (ctaSpec && !ctaWords.length) countryHits.push({ code: 'cta_not_found', expected: ctaSpec });
  const countryRules = {
    checked: true, rules_version: RULES_VERSION, country: content.country, rule_set: ruleSet,
    hits: countryHits, urls, lead_words: leadWords, cta_words: ctaWords,
  };
  return { construction, country_rules: countryRules };
}

export async function runContentReview(client: PoolClient, content: ReviewContent): Promise<Record<string, unknown>> {
  const psResult = await client.query<{ industry_tag: string | null }>(
    'SELECT industry_tag FROM product_spaces WHERE product_space_id = $1', [content.product_space_id],
  );
  const industry = psResult.rows[0]?.industry_tag ?? null;
  const entries = (await activeWordlistEntries(client as unknown as Pool, industry, new Date())).filter(
    (entry) => entry.country === null || entry.country === content.country,
  );
  const result = evaluateCcr(entries, content.body ?? '');
  const reviewHits: Record<string, unknown> = {
    bans: result.bans, downgrades: result.downgrades, block_required: result.block_required,
  };
  reviewHits.semantic = await runSemanticCheck(client, content);
  const { construction, country_rules } = await runConstructionAndCountry(client, content, reviewHits);
  reviewHits.construction = construction;
  reviewHits.country_rules = country_rules;
  return reviewHits;
}

export async function invokeArticleQc(
  client: PoolClient,
  content: ReviewContent,
): Promise<{ score: number | null; issues: unknown[] }> {
  let invocation;
  try {
    invocation = await invokeSyntheticScene(client, 'ARTICLE-QC', {
      body: content.body ?? '', language: content.language,
      _final_id: content.final_id, _goal: content.goal,
    });
  } catch (error) {
    const reason = errName(error);
    await appendAudit(client, {
      tenantId: content.tenant_id, actorId: SYSTEM_ACTOR_ID, actorRoles: [], via: 'declared',
      action: 'content.quality_unavailable', entityType: 'content_product', entityId: content.content_id,
      detail: { final_id: content.final_id, reason },
    });
    return { score: null, issues: [{ qc_error: reason }] };
  }
  const rawScore = invocation.output.score;
  const issues = Array.isArray(invocation.output.issues) ? invocation.output.issues : [];
  const score = typeof rawScore === 'number' && !Number.isNaN(rawScore) && rawScore >= 0 && rawScore <= 1
    ? Math.round(rawScore * 10000) / 10000 : null;
  await client.query(
    `INSERT INTO skill_runs
       (run_id, skill_id, wf_id, tenant_id, product_space_id, intake_id, status, source,
        input, output, input_tokens, output_tokens, model_id, input_cost, output_cost,
        currency_code, confidence, created_by)
     VALUES ($1, 'ARTICLE-QC', $2, $3, $4, NULL, 'succeeded', 'llm_auto',
             $5::jsonb, $6::jsonb, 0, 0, $7, 0, 0, NULL, NULL, $8)`,
    [
      randomUUID(), WF_10, content.tenant_id, content.product_space_id,
      JSON.stringify({ final_id: content.final_id, kind: content.kind, language: content.language }),
      JSON.stringify({ score, issues }), invocation.model_id, SYSTEM_ACTOR_ID,
    ],
  );
  await appendAudit(client, {
    tenantId: content.tenant_id, actorId: SYSTEM_ACTOR_ID, actorRoles: [], via: 'declared',
    action: 'content.quality_scored', entityType: 'content_product', entityId: content.content_id,
    detail: { final_id: content.final_id, score, model_id: invocation.model_id },
  });
  return { score, issues };
}

export async function editContentBody(
  pool: Pool,
  contentId: string,
  tenantId: string,
  newBody: string,
  actor: { id: string; roles: string[] },
  via: 'staff_token' | 'agent_key' | 'client_key' | 'declared',
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{
      content_id: string; tenant_id: string; product_space_id: string; final_id: string | null;
      goal: string; kind: string; language: string; country: string | null;
      status: string; body: string | null;
    }>(
      `SELECT content_id, tenant_id, product_space_id, final_id, goal, kind, language,
              country, status, body
         FROM content_products WHERE content_id = $1 AND tenant_id = $2 FOR UPDATE`,
      [contentId, tenantId],
    );
    const content = found.rows[0];
    if (!content) throw new AppError(404, 'content not found');
    if (content.status !== 'revising') throw new AppError(409, 'content is not in an editable state');
    if (!newBody || !newBody.trim()) throw new AppError(422, 'edited body must not be empty');
    const reviewContent: ReviewContent = { ...content, body: newBody };
    const reviewHits = await runContentReview(client, reviewContent);
    const qc = await invokeArticleQc(client, reviewContent);
    await client.query(
      `UPDATE content_products
          SET body = $2, review_hits = $3::jsonb, quality_score = $4, quality_issues = $5::jsonb,
              status = 'review', updated_at = now()
        WHERE content_id = $1`,
      [contentId, newBody, JSON.stringify(reviewHits), qc.score, JSON.stringify(qc.issues)],
    );
    await appendAudit(client, {
      tenantId: content.tenant_id, actorId: actor.id, actorRoles: actor.roles, via,
      action: 'content.body_edited', entityType: 'content_product', entityId: contentId,
      detail: { final_id: content.final_id, language: content.language, kind: content.kind },
    });
    await client.query('COMMIT');
    const fresh = await getContent(pool, contentId, tenantId);
    return fresh!.view;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
