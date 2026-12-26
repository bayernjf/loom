import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import { eligibleLanguages, getContent } from './content_read.js';
import { invokeArticleQc, runContentReview } from './content_review.js';
import { invokeSyntheticScene } from './model_registry/synthetic_invoke.js';

const SYSTEM_ACTOR_ID = 'system:llm-gateway';
const WF_10 = 'WF-10';

interface ContentRow {
  content_id: string; tenant_id: string; product_space_id: string; final_id: string | null;
  goal: string; kind: string; language: string; country: string | null; body: string | null;
}

interface FcwRow {
  final_id: string; tenant_id: string; product_space_id: string; pws_id: string;
  pcp_id: string; csp_package_id: string | null; cstp_package_id: string | null;
  cep_package_id: string | null; ccr_report_id: string | null; platform: string;
  slot_id: string; goal: string; country: string | null;
}

async function ensureFcwConsumable(client: PoolClient, finalId: string): Promise<void> {
  const result = await client.query<{ status: string; is_active: boolean }>(
    `SELECT status, is_active FROM fcw_snapshots
      WHERE final_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [finalId],
  );
  const snapshot = result.rows[0];
  if (!snapshot) return;
  if (snapshot.status !== 'frozen' || !snapshot.is_active) {
    throw new AppError(409, 'final content whitelist revoked');
  }
}

async function assembleMaterials(client: PoolClient, fcw: FcwRow): Promise<Record<string, unknown>> {
  let atoms: unknown = [];
  const pws = await client.query<{ snapshot: unknown }>(
    'SELECT snapshot FROM pws_snapshots WHERE pws_id = $1', [fcw.pws_id],
  );
  const snapshot = pws.rows[0]?.snapshot;
  if (snapshot && typeof snapshot === 'object') {
    atoms = (snapshot as { atoms?: unknown }).atoms ?? [];
  }
  const packageIds = [fcw.csp_package_id, fcw.cstp_package_id, fcw.cep_package_id].filter(
    (id): id is string => Boolean(id),
  );
  const packages: Record<string, unknown> = { csp: {}, cstp: {}, cep: {} };
  if (packageIds.length) {
    const pkgs = await client.query<{ package_id: string; payload: unknown }>(
      'SELECT package_id, payload FROM packages WHERE package_id = ANY($1)', [packageIds],
    );
    const byId = new Map(pkgs.rows.map((row) => [row.package_id, row.payload]));
    if (fcw.csp_package_id) packages.csp = byId.get(fcw.csp_package_id) ?? {};
    if (fcw.cstp_package_id) packages.cstp = byId.get(fcw.cstp_package_id) ?? {};
    if (fcw.cep_package_id) packages.cep = byId.get(fcw.cep_package_id) ?? {};
  }
  let weights: unknown = {};
  const pcp = await client.query<{ weights: unknown }>(
    'SELECT weights FROM pcp_weight_tables WHERE pcp_id = $1', [fcw.pcp_id],
  );
  if (pcp.rows[0]) weights = pcp.rows[0].weights;
  let ccrHits: unknown = {};
  if (fcw.ccr_report_id) {
    const report = await client.query<{ hits: unknown }>(
      'SELECT hits FROM ccr_reports WHERE ccr_id = $1', [fcw.ccr_report_id],
    );
    if (report.rows[0]) ccrHits = report.rows[0].hits;
  }
  return {
    final_id: fcw.final_id, goal: fcw.goal, platform: fcw.platform, country: fcw.country,
    atoms, packages, weights, ccr_hits: ccrHits,
  };
}

function materialsText(materials: Record<string, unknown>): string {
  const atoms = Array.isArray(materials.atoms) ? materials.atoms as Array<Record<string, unknown>> : [];
  const atomText = atoms.map((atom) => String(atom.content ?? '')).join(' ') || '（无原子）';
  return [
    `final_id=${String(materials.final_id ?? '')}`,
    `goal=${String(materials.goal ?? '')} platform=${String(materials.platform ?? '')} country=${String(materials.country || '通用')}`,
    `产品原子：${atomText}`,
    `三包：${JSON.stringify(materials.packages ?? {})}`,
    `平台权重：${JSON.stringify(materials.weights ?? {})}`,
    `合规命中：${JSON.stringify(materials.ccr_hits ?? {})}`,
  ].join('\n');
}

async function insertGenSkillRun(
  client: PoolClient,
  content: ContentRow,
  scene: string,
  modelId: string,
  output: Record<string, unknown>,
) {
  await client.query(
    `INSERT INTO skill_runs
       (run_id, skill_id, wf_id, tenant_id, product_space_id, intake_id, status, source,
        input, output, input_tokens, output_tokens, model_id, input_cost, output_cost,
        currency_code, confidence, created_by)
     VALUES ($1, $2, $3, $4, $5, NULL, 'succeeded', 'llm_auto',
             $6::jsonb, $7::jsonb, 0, 0, $8, 0, 0, NULL, NULL, $9)`,
    [
      randomUUID(), scene, WF_10, content.tenant_id, content.product_space_id,
      JSON.stringify({ final_id: content.final_id, kind: content.kind, language: content.language }),
      JSON.stringify(output), modelId, SYSTEM_ACTOR_ID,
    ],
  );
}

async function runGeneration(
  client: PoolClient,
  content: ContentRow,
  actor: { id: string; roles: string[] },
  via: CredentialVia,
) {
  if (!content.final_id) throw new AppError(404, 'final content whitelist not found');
  const fcwResult = await client.query<FcwRow>(
    `SELECT final_id, tenant_id, product_space_id, pws_id, pcp_id,
            csp_package_id, cstp_package_id, cep_package_id, ccr_report_id,
            platform, slot_id, goal, country
       FROM final_content_whitelists WHERE final_id = $1`,
    [content.final_id],
  );
  const fcw = fcwResult.rows[0];
  if (!fcw) throw new AppError(404, 'final content whitelist not found');
  await ensureFcwConsumable(client, content.final_id);
  const materials = await assembleMaterials(client, fcw);
  const isVideo = content.kind === 'video';
  const scene = isVideo ? 'VIDEO-GEN' : 'ARTICLE-GEN';
  const variables: Record<string, unknown> = {
    materials: materialsText(materials),
    language: content.language,
    _final_id: content.final_id,
  };
  if (!isVideo) variables._goal = content.goal;
  const invocation = await invokeSyntheticScene(client, scene, variables);
  let bodyValue: unknown;
  if (isVideo) {
    bodyValue = invocation.output.video_ref;
    if (typeof bodyValue !== 'string') throw new AppError(502, 'content generation returned invalid output');
  } else {
    bodyValue = invocation.output.body;
    if (typeof bodyValue !== 'string') throw new AppError(502, 'content generation returned invalid output');
  }
  await insertGenSkillRun(client, content, scene, invocation.model_id, isVideo ? { video_ref: bodyValue } : { body: bodyValue });
  await appendAudit(client, {
    tenantId: content.tenant_id, actorId: SYSTEM_ACTOR_ID, actorRoles: [], via,
    action: 'content.generated', entityType: 'content_product', entityId: content.content_id,
    detail: { final_id: content.final_id, model_id: invocation.model_id },
  });
  const reviewContent: ContentRow = { ...content, body: bodyValue };
  if (isVideo) {
    await client.query(
      `UPDATE content_products
          SET body = $2, review_hits = '{}'::jsonb, quality_score = NULL, quality_issues = NULL,
              status = 'review', updated_at = now()
        WHERE content_id = $1`,
      [content.content_id, bodyValue],
    );
    return;
  }
  const reviewHits = await runContentReview(client, reviewContent);
  const qc = await invokeArticleQc(client, reviewContent);
  await client.query(
    `UPDATE content_products
        SET body = $2, review_hits = $3::jsonb, quality_score = $4, quality_issues = $5::jsonb,
            status = 'review', updated_at = now()
      WHERE content_id = $1`,
    [content.content_id, bodyValue, JSON.stringify(reviewHits), qc.score, JSON.stringify(qc.issues)],
  );
  void actor;
}

export async function generateContent(
  pool: Pool,
  input: { final_id: string; kind: string; language: string },
  actor: { id: string; roles: string[] },
  via: CredentialVia,
) {
  if (!actor.roles.includes('operations')) throw new AppError(403, 'operations role required');
  if (input.kind !== 'article' && input.kind !== 'video') {
    throw new AppError(422, 'content kind not implemented');
  }
  const fcwResult = await pool.query<FcwRow>(
    `SELECT final_id, tenant_id, product_space_id, pws_id, pcp_id,
            csp_package_id, cstp_package_id, cep_package_id, ccr_report_id,
            platform, slot_id, goal, country
       FROM final_content_whitelists WHERE final_id = $1`,
    [input.final_id],
  );
  const fcw = fcwResult.rows[0];
  if (!fcw) throw new AppError(404, 'final content whitelist not found');
  const snap = await pool.query<{ status: string; is_active: boolean }>(
    `SELECT status, is_active FROM fcw_snapshots
      WHERE final_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [input.final_id],
  );
  if (snap.rows[0] && (snap.rows[0].status !== 'frozen' || !snap.rows[0].is_active)) {
    throw new AppError(409, 'final content whitelist revoked');
  }
  const eligibility = await eligibleLanguages(pool, input.final_id);
  if (!eligibility.eligible.includes(input.language)) {
    throw new AppError(422, 'language not eligible for this final');
  }
  const dup = await pool.query<{ content_id: string }>(
    `SELECT content_id FROM content_products
      WHERE final_id = $1 AND language = $2 AND kind = $3 AND status <> 'discarded'`,
    [input.final_id, input.language, input.kind],
  );
  if (dup.rows[0]) throw new AppError(409, 'content already exists for this final, language and kind');

  const contentId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO content_products
         (content_id, tenant_id, product_space_id, final_id, goal, platform, slot_id, country,
          kind, language, body, review_hits, status, regenerate_count, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL, '{}'::jsonb, 'generating', 0, $11)`,
      [
        contentId, fcw.tenant_id, fcw.product_space_id, fcw.final_id, fcw.goal,
        fcw.platform, fcw.slot_id, fcw.country, input.kind, input.language, actor.id,
      ],
    );
    const row: ContentRow = {
      content_id: contentId, tenant_id: fcw.tenant_id, product_space_id: fcw.product_space_id,
      final_id: fcw.final_id, goal: fcw.goal, kind: input.kind, language: input.language,
      country: fcw.country, body: null,
    };
    await runGeneration(client, row, actor, via);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const fresh = await getContent(pool, contentId);
  return fresh!.view;
}

export async function regenerateContent(
  pool: Pool,
  contentId: string,
  actor: { id: string; roles: string[] },
  via: CredentialVia,
) {
  if (!actor.roles.includes('operations')) throw new AppError(403, 'operations role required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<ContentRow & { status: string; regenerate_count: number }>(
      `SELECT content_id, tenant_id, product_space_id, final_id, goal, kind, language,
              country, body, status, regenerate_count
         FROM content_products WHERE content_id = $1 FOR UPDATE`,
      [contentId],
    );
    const row = found.rows[0];
    if (!row) throw new AppError(404, 'content not found');
    if (row.status !== 'revising') throw new AppError(422, 'regeneration only allowed in revising state');
    await client.query(
      `UPDATE content_products
          SET regenerate_count = regenerate_count + 1, status = 'generating', updated_at = now()
        WHERE content_id = $1`,
      [contentId],
    );
    await runGeneration(client, row, actor, via);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const fresh = await getContent(pool, contentId);
  return fresh!.view;
}
