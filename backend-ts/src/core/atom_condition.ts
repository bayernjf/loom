import type { Pool } from 'pg';

import { AppError } from '../errors.js';

function iso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function parseSort(query: Record<string, unknown>): 'created_at' | 'affinity' {
  const sort = query.sort;
  if (sort === undefined || sort === 'created_at') return 'created_at';
  if (sort === 'affinity') return 'affinity';
  throw new AppError(422, "sort: must be 'created_at' or 'affinity'");
}

interface CandidateRow {
  candidate_id: string;
  batch_id: string;
  product_space_id: string;
  pool_id: string;
  dimension_id: string | null;
  fid: string | null;
  content: string;
  fact_type: string | null;
  risk_level: string;
  risk_source: string;
  matched_words: unknown;
  affinity: number | null;
  low_affinity: boolean;
  evidence: string | null;
  evidence_due_at: Date | null;
  cluster_id: string | null;
  aliases: unknown;
  alias_of: string | null;
  status: string;
  reject_reason: string | null;
  approved_atom_id: string | null;
}

interface ConflictRow {
  conflict_id: string;
  candidate_id: string;
  type: string;
  status: string;
  resolved_at: Date | null;
}

const CANDIDATE_COLUMNS = `candidate_id, batch_id, product_space_id, pool_id,
  dimension_id, fid, content, fact_type, risk_level, risk_source, matched_words,
  affinity, low_affinity, evidence, evidence_due_at, cluster_id, aliases, alias_of,
  status, reject_reason, approved_atom_id`;

export async function listAtomCandidates(
  pool: Pool,
  productSpaceId: string,
  query: Record<string, unknown>,
) {
  const sort = parseSort(query);
  const status = typeof query.status === 'string' && query.status ? query.status : null;
  const where = ['product_space_id = $1'];
  const params: unknown[] = [productSpaceId];
  if (status !== null) {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  const order =
    sort === 'affinity'
      ? 'ORDER BY affinity DESC NULLS LAST, created_at ASC'
      : 'ORDER BY created_at ASC';
  const rows = await pool.query<CandidateRow>(
    `SELECT ${CANDIDATE_COLUMNS} FROM atom_candidates
      WHERE ${where.join(' AND ')} ${order}`,
    params,
  );
  const ids = rows.rows.map((row) => row.candidate_id);
  const conflictsByCandidate = new Map<string, ConflictRow[]>();
  if (ids.length > 0) {
    const conflicts = await pool.query<ConflictRow>(
      `SELECT conflict_id, candidate_id, type, status, resolved_at
         FROM atom_conflicts WHERE candidate_id = ANY($1)`,
      [ids],
    );
    for (const conflict of conflicts.rows) {
      const list = conflictsByCandidate.get(conflict.candidate_id) ?? [];
      list.push(conflict);
      conflictsByCandidate.set(conflict.candidate_id, list);
    }
  }
  return rows.rows.map((row) => candidateView(row, conflictsByCandidate.get(row.candidate_id) ?? []));
}

function candidateView(row: CandidateRow, conflicts: ConflictRow[]) {
  return {
    candidate_id: row.candidate_id,
    batch_id: row.batch_id,
    product_space_id: row.product_space_id,
    pool_id: row.pool_id,
    dimension_id: row.dimension_id,
    fid: row.fid,
    content: row.content,
    fact_type: row.fact_type,
    risk_level: row.risk_level,
    risk_source: row.risk_source,
    matched_words: row.matched_words,
    affinity: row.affinity,
    low_affinity: row.low_affinity,
    evidence: row.evidence,
    evidence_due_at: iso(row.evidence_due_at),
    cluster_id: row.cluster_id,
    aliases: row.aliases,
    alias_of: row.alias_of,
    status: row.status,
    reject_reason: row.reject_reason,
    approved_atom_id: row.approved_atom_id,
    conflicts: conflicts.map((conflict) => ({
      conflict_id: conflict.conflict_id,
      candidate_id: conflict.candidate_id,
      type: conflict.type,
      status: conflict.status,
      resolved_at: iso(conflict.resolved_at),
    })),
  };
}

export async function listAtomClusterMembers(pool: Pool, clusterId: string) {
  const rows = await pool.query<CandidateRow>(
    `SELECT ${CANDIDATE_COLUMNS} FROM atom_candidates
      WHERE cluster_id = $1
      ORDER BY candidate_id`,
    [clusterId],
  );
  const ids = rows.rows.map((row) => row.candidate_id);
  const conflictsByCandidate = new Map<string, ConflictRow[]>();
  if (ids.length > 0) {
    const conflicts = await pool.query<ConflictRow>(
      `SELECT conflict_id, candidate_id, type, status, resolved_at
         FROM atom_conflicts WHERE candidate_id = ANY($1)`,
      [ids],
    );
    for (const conflict of conflicts.rows) {
      const list = conflictsByCandidate.get(conflict.candidate_id) ?? [];
      list.push(conflict);
      conflictsByCandidate.set(conflict.candidate_id, list);
    }
  }
  let recommended: CandidateRow | null = null;
  let bestKey = -Infinity;
  for (const row of rows.rows) {
    const affinity = row.affinity === null ? -1 : Number(row.affinity);
    if (recommended === null || affinity > bestKey) {
      recommended = row;
      bestKey = affinity;
    }
  }
  return {
    cluster_id: clusterId,
    recommended_keeper_id: recommended ? recommended.candidate_id : null,
    members: rows.rows.map((row) => candidateView(row, conflictsByCandidate.get(row.candidate_id) ?? [])),
  };
}

interface AtomRow {
  atom_id: string;
  candidate_id: string;
  product_space_id: string;
  pool_id: string;
  dimension_id: string | null;
  fid: string | null;
  content: string;
  fact_type: string | null;
  aliases: unknown;
  risk_level: string;
  risk_source: string;
  status: string;
  reference_count: number;
}

export async function listAtoms(
  pool: Pool,
  productSpaceId: string,
  query: Record<string, unknown>,
) {
  const sort = parseSort(query);
  const status = typeof query.status === 'string' && query.status ? query.status : null;
  const where = ['product_space_id = $1'];
  const params: unknown[] = [productSpaceId];
  if (status !== null) {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  const order =
    sort === 'affinity'
      ? 'ORDER BY affinity DESC NULLS LAST, created_at ASC'
      : 'ORDER BY created_at ASC';
  const rows = await pool.query<AtomRow>(
    `SELECT atom_id, candidate_id, product_space_id, pool_id, dimension_id, fid,
            content, fact_type, aliases, risk_level, risk_source, status, reference_count
       FROM product_atom_instances
      WHERE ${where.join(' AND ')} ${order}`,
    params,
  );
  return rows.rows.map((row) => ({
    atom_id: row.atom_id,
    candidate_id: row.candidate_id,
    product_space_id: row.product_space_id,
    pool_id: row.pool_id,
    dimension_id: row.dimension_id,
    fid: row.fid,
    content: row.content,
    fact_type: row.fact_type,
    aliases: row.aliases,
    risk_level: row.risk_level,
    risk_source: row.risk_source,
    status: row.status,
    reference_count: row.reference_count,
  }));
}

interface PwcRow {
  pwc_id: string;
  product_space_id: string;
  source: string;
  goals: unknown;
  weight: number | null;
  compliance_result: unknown;
  score: number | null;
  score_detail: unknown;
  score_incomplete: boolean;
  dup_of: string | null;
  is_backup: boolean;
  gate_status: string;
  status: string;
  reject_reason: string | null;
  usage_count: number;
  high_reuse: boolean;
  is_hot: boolean;
}

export async function listPwcs(
  pool: Pool,
  productSpaceId: string,
  query: Record<string, unknown>,
) {
  const status = typeof query.status === 'string' && query.status ? query.status : null;
  const where = ['product_space_id = $1'];
  const params: unknown[] = [productSpaceId];
  if (status !== null) {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  const rows = await pool.query<PwcRow>(
    `SELECT pwc_id, product_space_id, source, goals, weight, compliance_result,
            score, score_detail, score_incomplete, dup_of, is_backup,
            gate_status, status, reject_reason, usage_count, high_reuse, is_hot
       FROM condition_packages
      WHERE ${where.join(' AND ')}
      ORDER BY score DESC NULLS LAST, created_at ASC`,
    params,
  );
  const ids = rows.rows.map((row) => row.pwc_id);
  const itemsByPwc = new Map<string, string[]>();
  if (ids.length > 0) {
    const items = await pool.query<{ pwc_id: string; atom_id: string }>(
      `SELECT pwc_id, atom_id FROM pwc_combo_items
        WHERE pwc_id = ANY($1) ORDER BY item_id`,
      [ids],
    );
    for (const item of items.rows) {
      const list = itemsByPwc.get(item.pwc_id) ?? [];
      list.push(item.atom_id);
      itemsByPwc.set(item.pwc_id, list);
    }
  }
  return rows.rows.map((row) => ({
    pwc_id: row.pwc_id,
    product_space_id: row.product_space_id,
    source: row.source,
    goals: row.goals,
    weight: row.weight,
    compliance: row.compliance_result,
    score: row.score,
    score_detail: row.score_detail,
    score_incomplete: row.score_incomplete,
    dup_of: row.dup_of,
    is_backup: row.is_backup,
    gate_status: row.gate_status,
    status: row.status,
    reject_reason: row.reject_reason,
    usage_count: row.usage_count,
    high_reuse: row.high_reuse,
    is_hot: row.is_hot,
    combo_atom_ids: itemsByPwc.get(row.pwc_id) ?? [],
  }));
}

interface G2CandidateRow {
  candidate_id: string;
  tenant_id: string | null;
  field_name: string;
  definition: string | null;
  source_layer: string;
  source_route: string | null;
  confidence: number | null;
  dup: boolean;
  related_fid: string | null;
  status: string;
}

export async function listG2Candidates(pool: Pool, query: Record<string, unknown>) {
  const status = typeof query.status === 'string' && query.status ? query.status : null;
  const where: string[] = [];
  const params: unknown[] = [];
  if (status !== null) {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  const rows = await pool.query<G2CandidateRow>(
    `SELECT candidate_id, tenant_id, field_name, definition, source_layer,
            source_route, confidence, dup, related_fid, status
       FROM g2_field_candidates
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at ASC`,
    params,
  );
  return rows.rows.map((row) => ({
    candidate_id: row.candidate_id,
    tenant_id: row.tenant_id,
    field_name: row.field_name,
    definition: row.definition,
    source_layer: row.source_layer,
    source_route: row.source_route,
    confidence: row.confidence,
    dup: row.dup,
    related_fid: row.related_fid,
    status: row.status,
  }));
}
