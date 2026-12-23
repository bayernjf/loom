import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import { runPwcFunnel } from './pwc_funnel.js';
import { submitFieldPool, type DimensionInput } from './field_pool_submit.js';
import { submitAtomBatch, type AtomBatchItem } from './atom_batch_submit.js';
import { resolveC7, submitC1Recognition, type C7Proposal } from './modeling_c1_c7.js';
import { loadRegistry, reviewRole, validatePayload } from './skill7_delivery.js';
import { deriveRisk, RISK_RANK } from './workbench_read.js';

type Actor = { id: string; roles: string[] };

export interface SkillCandidateRow {
  candidate_id: string;
  run_id: string;
  candidate_index: number;
  skill_id: string;
  wf_id: string;
  tenant_id: string | null;
  product_space_id: string | null;
  intake_id: string | null;
  target_type: string;
  payload: Record<string, unknown>;
  state: string;
  applied_refs: unknown;
  human_modified: boolean;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date | null;
}

const CANDIDATE_COLUMNS = `candidate_id, run_id, candidate_index, skill_id, wf_id,
  tenant_id, product_space_id, intake_id, target_type, payload, state,
  applied_refs, human_modified, review_note, reviewed_by, reviewed_at, created_at`;

export function skillCandidateView(cand: SkillCandidateRow) {
  return {
    candidate_id: cand.candidate_id,
    run_id: cand.run_id,
    candidate_index: cand.candidate_index,
    skill_id: cand.skill_id,
    wf_id: cand.wf_id,
    tenant_id: cand.tenant_id,
    product_space_id: cand.product_space_id,
    intake_id: cand.intake_id,
    target_type: cand.target_type,
    payload: cand.payload,
    state: cand.state,
    applied_refs: cand.applied_refs,
    human_modified: cand.human_modified,
    review_note: cand.review_note,
    reviewed_by: cand.reviewed_by,
    reviewed_at: cand.reviewed_at ? cand.reviewed_at.toISOString() : null,
    created_at: cand.created_at ? cand.created_at.toISOString() : null,
  };
}

async function resolveReviewTodo(
  client: PoolClient,
  candidateId: string,
  resolution: string,
): Promise<void> {
  await client.query(
    `UPDATE ops_todos
        SET status = 'resolved', resolved_at = now(), resolution = $2
      WHERE todo_type = (SELECT todo_type FROM ops_todos
                          WHERE entity_type = 'skill_candidate' AND entity_id = $1
                            AND status IN ('open', 'escalated') LIMIT 1)
        AND entity_type = 'skill_candidate' AND entity_id = $1
        AND status IN ('open', 'escalated')`,
    [candidateId, resolution],
  );
}

async function applyPackageDraft(client: PoolClient, payload: Record<string, unknown>): Promise<string[]> {
  if (!Object.keys(payload).length) {
    throw new AppError(422, 'package_draft payload must be a non-empty dict');
  }
  const goalResult = await client.query<{ code: string }>(
    "SELECT code FROM content_goals WHERE status = 'active'",
  );
  const goalCodes = new Set(goalResult.rows.map((row) => row.code));
  const optionPools: Record<string, Set<string>> = { struct: new Set(), tone: new Set(), style: new Set() };
  const optionResult = await client.query<{ pool: string; options: unknown; status: string }>(
    "SELECT pool, options, status FROM pool_options WHERE pool = ANY($1)",
    [['struct', 'tone', 'style']],
  );
  for (const row of optionResult.rows) {
    if (row.status === 'active' && Array.isArray(row.options)) {
      optionPools[row.pool] = new Set(row.options.map(String));
    }
  }
  const refs: string[] = [];
  const goals = payload.goals ?? [];
  if (Array.isArray(goals)) {
    for (const item of goals) {
      const goal = item && typeof item === 'object' && !Array.isArray(item)
        ? (item as Record<string, unknown>).goal : null;
      if (goal === null || goal === undefined) continue;
      if (typeof goal !== 'string' || !goalCodes.has(goal)) {
        throw new AppError(422, `goal ${JSON.stringify(goal)} not in ContentGoal active dictionary`);
      }
      refs.push(`goal:${goal}`);
    }
  }
  const structures = payload.structures ?? [];
  if (Array.isArray(structures)) {
    for (const item of structures) {
      const structure = item && typeof item === 'object' && !Array.isArray(item)
        ? (item as Record<string, unknown>).structure : null;
      if (structure === null || structure === undefined) continue;
      if (typeof structure !== 'string' || !optionPools.struct!.has(structure)) {
        throw new AppError(422, `structure ${JSON.stringify(structure)} not in struct pool options`);
      }
      refs.push(`structure:${structure}`);
    }
  }
  const tone = payload.tone;
  if (tone !== undefined && tone !== null) {
    if (typeof tone !== 'string' || !optionPools.tone!.has(tone)) {
      throw new AppError(422, `tone ${JSON.stringify(tone)} not in tone pool options`);
    }
    refs.push(`tone:${tone}`);
  }
  const style = payload.style;
  if (style !== undefined && style !== null) {
    if (typeof style !== 'string' || !optionPools.style!.has(style)) {
      throw new AppError(422, `style ${JSON.stringify(style)} not in style pool options`);
    }
    refs.push(`style:${style}`);
  }
  const goal = payload.goal;
  if (goal !== undefined && goal !== null) {
    if (typeof goal !== 'string' || !goalCodes.has(goal)) {
      throw new AppError(422, `goal ${JSON.stringify(goal)} not in ContentGoal active dictionary`);
    }
    refs.push(`goal:${goal}`);
  }
  if (!refs.length) {
    throw new AppError(422, 'package_draft payload carries no in-dictionary goal/struct/tone/style value');
  }
  return refs;
}

async function applyCandidate(
  pool: Pool,
  candidate: SkillCandidateRow,
  payload: Record<string, unknown>,
  actor: Actor,
  via: CredentialVia,
): Promise<string[]> {
  if (candidate.target_type === 'pwc_combo') {
    if (!candidate.product_space_id) throw new AppError(422, 'pwc_combo candidate missing product_space_id');
    const created = await runPwcFunnel(pool, candidate.product_space_id, {
      combos: payload.combos as unknown as Array<Parameters<typeof runPwcFunnel>[2]['combos'][number]>,
      batch_size: payload.batch_size as number | null | undefined,
      source: 'ai',
    }, actor, via);
    return created.map((row) => String(row.pwc_id));
  }
  if (candidate.target_type === 'field_plan') {
    if (!candidate.product_space_id) throw new AppError(422, 'field_plan candidate missing product_space_id');
    const result = await submitFieldPool(pool, candidate.product_space_id, {
      dimensions: payload.dimensions as DimensionInput[],
      target_atom_min: payload.target_atom_min as number | null | undefined,
      target_atom_max: payload.target_atom_max as number | null | undefined,
    }, actor, via);
    return [result.pool_id];
  }
  if (candidate.target_type === 'c1_recognition') {
    if (!candidate.intake_id) throw new AppError(422, 'c1_recognition candidate missing intake_id');
    const result = await submitC1Recognition(pool, candidate.intake_id, {
      signals: payload.signals as Record<string, number>,
      candidates: (payload.candidates ?? []) as Array<{ category_id: string; conf: number }>,
      industry: payload.industry as string | null | undefined,
      category_pending_id: payload.category_pending_id as string | null | undefined,
      actor,
    });
    return [result.record_id];
  }
  if (candidate.target_type === 'atom_batch') {
    if (!candidate.product_space_id) throw new AppError(422, 'atom_batch candidate missing product_space_id');
    const items = ((payload.items ?? []) as Array<Record<string, unknown>>).map((item) => ({ ...item }));
    const result = await submitAtomBatch(pool, candidate.product_space_id, {
      items: items as unknown as AtomBatchItem[],
      batch_size: payload.batch_size as number | null | undefined,
      source: 'ai',
    }, actor, via);
    return [result.batch_id];
  }
  if (candidate.target_type === 'c7_layer4') {
    if (!candidate.intake_id) throw new AppError(422, 'c7_layer4 candidate missing intake_id');
    const result = await resolveC7(pool, candidate.intake_id, {
      category_id: payload.category_id as string,
      required_fids: (payload.required_fids ?? []) as string[],
      l4_proposals: (payload.l4_proposals ?? []) as C7Proposal[],
      actor,
    });
    return [result.run_id];
  }
  if (candidate.target_type === 'package_draft') {
    const client = await pool.connect();
    try {
      return await applyPackageDraft(client, payload);
    } finally {
      client.release();
    }
  }
  throw new AppError(422, `no adapter for target_type ${candidate.target_type}`);
}

async function fetchCandidate(pool: Pool, candidateId: string): Promise<SkillCandidateRow | null> {
  const result = await pool.query<SkillCandidateRow>(
    `SELECT ${CANDIDATE_COLUMNS} FROM skill_candidates WHERE candidate_id = $1`,
    [candidateId],
  );
  return result.rows[0] ?? null;
}

export interface DecisionInput {
  decision: 'confirmed' | 'modified' | 'rejected';
  payload?: Record<string, unknown> | null | undefined;
  reason?: string | null | undefined;
}

export async function decideSkillCandidate(
  pool: Pool,
  candidateId: string,
  body: DecisionInput,
  actor: Actor,
  via: CredentialVia,
) {
  const candidate = await fetchCandidate(pool, candidateId);
  if (!candidate) throw new AppError(404, 'skill candidate not found');
  const registry = loadRegistry();
  const requiredRole = reviewRole(registry.workflows, candidate.wf_id);
  if (!actor.roles.includes(requiredRole)) {
    throw new AppError(403, `requires one of roles: ${requiredRole}`);
  }
  if (candidate.state !== 'pending_review') {
    throw new AppError(409, `candidate is ${candidate.state}, only pending_review candidates accept decisions`);
  }
  const now = new Date();
  if (body.decision === 'rejected') {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query<SkillCandidateRow>(
        `UPDATE skill_candidates
            SET state = 'archived', review_note = $2, reviewed_by = $3, reviewed_at = $4
          WHERE candidate_id = $1
          RETURNING ${CANDIDATE_COLUMNS}`,
        [candidateId, body.reason ?? null, actor.id, now],
      );
      await resolveReviewTodo(client, candidateId, 'archived');
      await appendAudit(client, {
        tenantId: candidate.tenant_id ?? '',
        actorId: actor.id,
        actorRoles: actor.roles,
        via,
        action: 'skill7.candidate_rejected',
        entityType: 'skill_candidate',
        entityId: candidateId,
        detail: { run_id: candidate.run_id, reason: body.reason ?? null },
      });
      await client.query('COMMIT');
      return skillCandidateView(updated.rows[0]!);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  let nextPayload = candidate.payload;
  let humanModified = false;
  if (body.decision === 'modified') {
    if (body.payload === null || body.payload === undefined) {
      throw new AppError(422, 'decision=modified requires a replacement payload');
    }
    validatePayload(candidate.target_type, body.payload);
    nextPayload = body.payload;
    humanModified = true;
  }
  const appliedRefs = await applyCandidate(pool, candidate, nextPayload, actor, via);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query<SkillCandidateRow>(
      `UPDATE skill_candidates
          SET state = 'applied', payload = $2::jsonb, human_modified = human_modified OR $3,
              reviewed_by = $4, reviewed_at = $5, review_note = $6, applied_refs = $7::jsonb
        WHERE candidate_id = $1
        RETURNING ${CANDIDATE_COLUMNS}`,
      [
        candidateId, JSON.stringify(nextPayload), humanModified, actor.id, now,
        body.reason ?? null, JSON.stringify(appliedRefs),
      ],
    );
    await resolveReviewTodo(client, candidateId, 'applied');
    await appendAudit(client, {
      tenantId: candidate.tenant_id ?? '',
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'skill7.candidate_applied',
      entityType: 'skill_candidate',
      entityId: candidateId,
      detail: { run_id: candidate.run_id, decision: body.decision, applied_refs: appliedRefs },
    });
    await client.query('COMMIT');
    return skillCandidateView(updated.rows[0]!);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function knob(pool: Pool, key: string, fallback: number): Promise<number> {
  const result = await pool.query<{ value: unknown }>('SELECT value FROM config_items WHERE key = $1', [key]);
  if (!result.rows[0]) return fallback;
  const value = Number(result.rows[0].value);
  return Number.isFinite(value) ? value : fallback;
}

export async function batchApproveSkillCandidates(
  pool: Pool,
  candidateIds: string[],
  reason: string | null | undefined,
  actor: Actor,
  via: CredentialVia,
) {
  const rows = await pool.query<SkillCandidateRow>(
    `SELECT ${CANDIDATE_COLUMNS} FROM skill_candidates WHERE candidate_id = ANY($1)`,
    [candidateIds],
  );
  const byId = new Map(rows.rows.map((row) => [row.candidate_id, row]));
  const missing = candidateIds.filter((id) => !byId.has(id));
  if (missing.length) {
    throw new AppError(404, `candidate(s) not found: [${missing.map((id) => `'${id}'`).join(', ')}]`);
  }
  const candidates = candidateIds.map((id) => byId.get(id)!);
  for (const candidate of candidates) {
    if (candidate.state !== 'pending_review') {
      throw new AppError(409, `candidate ${candidate.candidate_id} is ${candidate.state}, not pending_review`);
    }
  }
  const registry = loadRegistry();
  for (const candidate of candidates) {
    const requiredRole = reviewRole(registry.workflows, candidate.wf_id);
    if (!actor.roles.includes(requiredRole)) {
      throw new AppError(403, `candidate ${candidate.candidate_id} (${candidate.wf_id}): requires one of roles: ${requiredRole}`);
    }
  }
  const runIds = [...new Set(candidates.map((candidate) => candidate.run_id))];
  const runs = await pool.query<{ run_id: string; confidence: number | null }>(
    'SELECT run_id, confidence FROM skill_runs WHERE run_id = ANY($1)',
    [runIds],
  );
  const confidenceByRun = new Map(runs.rows.map((row) => [row.run_id, row.confidence]));
  const industries = [...new Set(candidates
    .filter((candidate) => candidate.target_type === 'c1_recognition' && typeof candidate.payload.industry === 'string' && candidate.payload.industry)
    .map((candidate) => String(candidate.payload.industry)))];
  const sensitive = new Set<string>();
  if (industries.length) {
    const industryRows = await pool.query<{ industry: string }>(
      'SELECT industry FROM c1_industry_thresholds WHERE industry = ANY($1) AND sensitive = true',
      [industries],
    );
    for (const row of industryRows.rows) sensitive.add(row.industry);
  }
  const threshold = await knob(pool, 'review.batch_pass_confidence', 0.85);
  for (const candidate of candidates) {
    const confidence = confidenceByRun.get(candidate.run_id) ?? null;
    const risk = deriveRisk(candidate.target_type, candidate.payload, sensitive);
    const rank = RISK_RANK[risk.level] ?? 0;
    if (confidence === null || confidence === undefined) {
      throw new AppError(422, `candidate ${candidate.candidate_id} not batch-eligible: run confidence missing`);
    }
    if (confidence <= threshold) {
      throw new AppError(422, `candidate ${candidate.candidate_id} not batch-eligible: confidence ${confidence} <= ${threshold}`);
    }
    if (rank >= 2) {
      throw new AppError(422, `candidate ${candidate.candidate_id} not batch-eligible: risk_level ${risk.level} requires single review`);
    }
  }
  const applied = [];
  for (const candidate of candidates) {
    applied.push(await decideSkillCandidate(pool, candidate.candidate_id, {
      decision: 'confirmed', reason: reason ?? null, payload: null,
    }, actor, via));
  }
  const client = await pool.connect();
  try {
    await appendAudit(client, {
      tenantId: candidates[0]!.tenant_id ?? '',
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'workbench.batch_approved',
      entityType: 'skill_candidate',
      entityId: applied[0]!.candidate_id,
      detail: { candidate_ids: applied.map((item) => item.candidate_id) },
    });
  } finally {
    client.release();
  }
  return { approved: applied, count: applied.length };
}
