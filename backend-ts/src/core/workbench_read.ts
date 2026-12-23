import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { parsePaging } from './observability_read.js';

const TARGET_TYPES = new Set(['pwc_combo', 'field_plan', 'c1_recognition', 'atom_batch', 'c7_layer4']);
const STATES = new Set(['pending_review', 'applied', 'archived']);
const RISKS = new Set(['critical', 'high', 'medium', 'low']);
export const RISK_RANK: Record<string, number> = { low: 0, medium: 1, high: 2, critical: 3 };
const BATCH_RISK_CEILING = 2;

interface CandidateRow {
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
  human_modified: boolean;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date | null;
}

function knobNumber(pool: Pool, key: string, fallback: number): Promise<number> {
  return pool
    .query<{ value: unknown }>('SELECT value FROM config_items WHERE key = $1', [key])
    .then((result) => {
      if (result.rows.length === 0) return fallback;
      const parsed = Number(result.rows[0]!.value);
      return Number.isFinite(parsed) ? parsed : fallback;
    });
}

function payloadConfidences(node: unknown, found: number[]): number[] {
  if (Array.isArray(node)) {
    for (const item of node) payloadConfidences(item, found);
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'confidence' && typeof value === 'number' && Number.isFinite(value)) {
        found.push(value);
      } else {
        payloadConfidences(value, found);
      }
    }
  }
  return found;
}

function needsDetail(targetType: string, payload: Record<string, unknown>, line: number): boolean {
  if (targetType !== 'package_draft' || payload === null || Array.isArray(payload)) return false;
  return payloadConfidences(payload, []).some((conf) => conf < line);
}

export function deriveRisk(
  targetType: string,
  payload: Record<string, unknown>,
  sensitive: Set<string>,
): { level: string; reason: string } {
  if (targetType === 'atom_batch') {
    const levels: string[] = [];
    const items = Array.isArray(payload.items) ? payload.items : [];
    for (const item of items) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const risk = (item as Record<string, unknown>).ai_risk;
        levels.push(typeof risk === 'string' ? risk : 'low');
      }
    }
    let top = 'low';
    for (const level of levels) {
      if ((RISK_RANK[level] ?? 0) > (RISK_RANK[top] ?? 0)) top = level;
    }
    return { level: top, reason: 'atom_batch.max_ai_risk' };
  }
  if (targetType === 'c1_recognition') {
    const industry = payload.industry;
    if (!industry) return { level: 'low', reason: 'c1_recognition.industry_unregistered' };
    if (typeof industry === 'string' && sensitive.has(industry)) {
      return { level: 'critical', reason: 'c1_recognition.sensitive_industry' };
    }
    return { level: 'low', reason: 'c1_recognition.industry_not_sensitive' };
  }
  return { level: 'low', reason: 'no_risk_signal' };
}

function parseTargetTypes(raw: unknown): string[] | null {
  if (raw === undefined) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0) return null;
  const result: string[] = [];
  for (const value of list) {
    if (typeof value !== 'string' || !TARGET_TYPES.has(value)) {
      throw new AppError(422, 'target_type: invalid value');
    }
    result.push(value);
  }
  return result.length > 0 ? result : null;
}

export async function listReviewWorkbenchCandidates(pool: Pool, query: Record<string, unknown>) {
  const state = query.state === undefined ? 'pending_review' : query.state;
  if (typeof state !== 'string' || !STATES.has(state)) {
    throw new AppError(422, 'state: invalid value');
  }
  const targetTypes = parseTargetTypes(query.target_type);
  const wfId = typeof query.wf_id === 'string' && query.wf_id ? query.wf_id : null;
  let riskLevel: string | null = null;
  if (query.risk_level !== undefined) {
    if (typeof query.risk_level !== 'string' || !RISKS.has(query.risk_level)) {
      throw new AppError(422, 'risk_level: invalid value');
    }
    riskLevel = query.risk_level;
  }
  const paging = parsePaging(query, { limit: 50, maxLimit: 200 });
  const where = ['state = $1'];
  const params: unknown[] = [state];
  if (targetTypes) {
    params.push(targetTypes);
    where.push(`target_type = ANY($${params.length})`);
  }
  if (wfId !== null) {
    params.push(wfId);
    where.push(`wf_id = $${params.length}`);
  }
  const rows = await pool.query<CandidateRow>(
    `SELECT candidate_id, run_id, candidate_index, skill_id, wf_id, tenant_id,
            product_space_id, intake_id, target_type, payload, state, human_modified,
            review_note, reviewed_by, reviewed_at, created_at
       FROM skill_candidates
      WHERE ${where.join(' AND ')}`,
    params,
  );
  const runIds = [...new Set(rows.rows.map((row) => row.run_id))];
  const confidenceByRun = new Map<string, number | null>();
  if (runIds.length > 0) {
    const runs = await pool.query<{ run_id: string; confidence: number | null }>(
      'SELECT run_id, confidence FROM skill_runs WHERE run_id = ANY($1)',
      [runIds],
    );
    for (const run of runs.rows) confidenceByRun.set(run.run_id, run.confidence);
  }
  const industries = [
    ...new Set(
      rows.rows
        .filter((row) => row.target_type === 'c1_recognition' && typeof row.payload?.industry === 'string' && row.payload.industry)
        .map((row) => row.payload.industry as string),
    ),
  ];
  const sensitive = new Set<string>();
  if (industries.length > 0) {
    const industryRows = await pool.query<{ industry: string }>(
      'SELECT industry FROM c1_industry_thresholds WHERE industry = ANY($1) AND sensitive = TRUE',
      [industries],
    );
    for (const row of industryRows.rows) sensitive.add(row.industry);
  }
  const batchThreshold = await knobNumber(pool, 'review.batch_pass_confidence', 0.85);
  const needsDetailLine = await knobNumber(pool, 'fieldpool.needs_detail_conf', 0.85);
  const now = new Date();
  const enriched = rows.rows.map((row) => {
    const risk = deriveRisk(row.target_type, row.payload ?? {}, sensitive);
    const confidence = confidenceByRun.get(row.run_id) ?? null;
    const rank = RISK_RANK[risk.level] ?? 0;
    return {
      row,
      confidence,
      riskLevel: risk.level,
      riskRank: rank,
      riskReason: risk.reason,
      needsDetail: needsDetail(row.target_type, row.payload, needsDetailLine),
    };
  });
  const filtered = enriched.filter((item) => riskLevel === null || item.riskLevel === riskLevel);
  filtered.sort((a, b) => {
    if (a.riskRank !== b.riskRank) return b.riskRank - a.riskRank;
    const aTime = a.row.created_at ? new Date(a.row.created_at).getTime() : now.getTime();
    const bTime = b.row.created_at ? new Date(b.row.created_at).getTime() : now.getTime();
    if (aTime !== bTime) return aTime - bTime;
    return a.row.candidate_id.localeCompare(b.row.candidate_id);
  });
  const page = filtered.slice(paging.offset, paging.offset + paging.limit);
  return {
    total: filtered.length,
    limit: paging.limit,
    offset: paging.offset,
    batch_pass_confidence: batchThreshold,
    candidates: page.map((item) => {
      const row = item.row;
      const createdAt = row.created_at ? new Date(row.created_at) : null;
      const reviewedAt = row.reviewed_at ? new Date(row.reviewed_at) : null;
      const eligible =
        item.confidence !== null &&
        item.confidence > batchThreshold &&
        item.riskRank < BATCH_RISK_CEILING;
      return {
        candidate_id: row.candidate_id,
        run_id: row.run_id,
        candidate_index: row.candidate_index,
        skill_id: row.skill_id,
        wf_id: row.wf_id,
        tenant_id: row.tenant_id,
        product_space_id: row.product_space_id,
        intake_id: row.intake_id,
        target_type: row.target_type,
        payload: row.payload,
        state: row.state,
        human_modified: row.human_modified,
        review_note: row.review_note,
        reviewed_by: row.reviewed_by,
        reviewed_at: reviewedAt ? reviewedAt.toISOString() : null,
        created_at: createdAt ? createdAt.toISOString() : null,
        wait_seconds:
          row.state === 'pending_review' && createdAt
            ? Math.trunc((now.getTime() - createdAt.getTime()) / 1000)
            : null,
        confidence: item.confidence,
        risk_level: item.riskLevel,
        risk_rank: item.riskRank,
        risk_reason: item.riskReason,
        needs_detail: item.needsDetail,
        batch_eligible: row.state === 'pending_review' ? eligible : false,
      };
    }),
  };
}