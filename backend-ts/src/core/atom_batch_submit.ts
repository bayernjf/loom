import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import { activeWordlistEntries } from './compliance_read.js';

type Actor = { id: string; roles: string[] };

export interface AtomBatchItem {
  content: string;
  dimension_id: string;
  ai_risk?: 'critical' | 'high' | 'medium' | 'low' | undefined;
  affinity?: number | null | undefined;
  evidence?: string | null | undefined;
  fact_type?: string | null | undefined;
  cluster_id?: string | null | undefined;
}

const RISK_RANK: Record<string, number> = { critical: 3, high: 2, medium: 1, low: 0 };

function normalizeText(text: string): string {
  return text.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

async function knob(client: PoolClient, key: string, fallback: number): Promise<number> {
  const result = await client.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = $1`,
    [key],
  );
  if (result.rows.length === 0) return fallback;
  const value = Number(result.rows[0]!.value);
  return Number.isFinite(value) ? value : fallback;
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
  tenant_id: string;
}

const CAND_COLS = `candidate_id, batch_id, product_space_id, pool_id, dimension_id, fid,
  content, fact_type, risk_level, risk_source, matched_words, affinity, low_affinity,
  evidence, evidence_due_at, cluster_id, aliases, alias_of, status, reject_reason,
  approved_atom_id, tenant_id`;

function iso(value: Date | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

export async function submitAtomBatch(
  pool: Pool,
  productSpaceId: string,
  body: {
    items: AtomBatchItem[];
    source?: 'ai' | 'manual' | undefined;
    batch_size?: number | null | undefined;
  },
  actor: Actor,
  via: CredentialVia,
) {
  const source = body.source ?? 'ai';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const psResult = await client.query<{
      tenant_id: string;
      sensitive_industry: boolean;
      industry_tag: string | null;
    }>(
      `SELECT tenant_id, sensitive_industry, industry_tag
         FROM product_spaces WHERE product_space_id = $1`,
      [productSpaceId],
    );
    const ps = psResult.rows[0];
    if (!ps) throw new AppError(404, 'product space not found');

    const poolResult = await client.query<{
      pool_id: string;
      gate: string;
      target_atom_max: number;
    }>(
      `SELECT pool_id, gate, target_atom_max FROM field_pools
        WHERE product_space_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [productSpaceId],
    );
    const fieldPool = poolResult.rows[0];
    if (!fieldPool) throw new AppError(404, 'field pool not found');
    if (fieldPool.gate !== 'approved') {
      throw new AppError(409, 'atoms expand only under an approved FieldPool');
    }

    const defaultBatchSize =
      source === 'ai' || body.batch_size === undefined || body.batch_size === null
        ? ps.sensitive_industry
          ? await knob(client, 'atom.batch_size_sensitive', 20)
          : await knob(client, 'atom.batch_size_default', 50)
        : 0;
    const batchSize = body.batch_size ?? defaultBatchSize;
    if (body.items.length > batchSize) {
      throw new AppError(
        422,
        `batch has ${body.items.length} items, exceeding batch size ${batchSize} (Q14)`,
      );
    }

    if (source === 'ai') {
      const approved = await client.query<{ count: string }>(
        `SELECT COUNT(*) AS count FROM product_atom_instances
          WHERE product_space_id = $1 AND status IN ('approved', 'frozen')`,
        [productSpaceId],
      );
      const approvedCount = Number(approved.rows[0]?.count ?? 0);
      const targetMax = Number(fieldPool.target_atom_max);
      if (approvedCount >= targetMax) {
        throw new AppError(
          409,
          `approved atoms ${approvedCount} reached target ${targetMax} (Q15)`,
        );
      }
    }

    const dimIds = [...new Set(body.items.map((item) => item.dimension_id))];
    const dimsResult = await client.query<{
      dimension_id: string;
      status: string;
      fid: string | null;
    }>(
      `SELECT dimension_id, status, fid FROM fp_dimensions
        WHERE pool_id = $1 AND dimension_id = ANY($2)`,
      [fieldPool.pool_id, dimIds],
    );
    const dims = new Map(dimsResult.rows.map((row) => [row.dimension_id, row]));
    for (const dimId of dimIds) {
      const dim = dims.get(dimId);
      if (!dim || dim.status !== 'selected') {
        throw new AppError(
          422,
          `dimension ${dimId} is not a selected dimension of the pool`,
        );
      }
    }

    const seen = new Set<string>();
    for (const item of body.items) {
      const normalized = normalizeText(item.content);
      if (seen.has(normalized)) {
        throw new AppError(422, `duplicate atom content within batch: ${item.content}`);
      }
      seen.add(normalized);
    }

    for (const item of body.items) {
      if (item.fact_type === undefined || item.fact_type === null) continue;
      const normalized = normalizeText(item.content);
      const existing = await client.query(
        `SELECT 1 FROM atom_candidates
          WHERE normalized = $1 AND fact_type IS NOT NULL
            AND status IN ('pending_review', 'pending_evidence', 'approved')
          UNION ALL
         SELECT 1 FROM product_atom_instances
          WHERE normalized = $1 AND fact_type IS NOT NULL
            AND status NOT IN ('merged', 'archived')
         LIMIT 1`,
        [normalized],
      );
      if (existing.rows.length > 0) {
        throw new AppError(
          409,
          `product-fact atom value already exists: ${item.content} (${item.fact_type})`,
        );
      }
    }

    const entries = await activeWordlistEntries(pool, ps.industry_tag, new Date());
    const lowAffinityLine = await knob(client, 'atom.low_affinity_line', 0.5);
    const evidenceDays = await knob(client, 'atom.evidence_timeout_days', 7);
    const now = new Date();
    const batchId = randomUUID();
    await client.query(
      `INSERT INTO atom_batches
         (batch_id, tenant_id, product_space_id, pool_id, batch_size, source,
          sensitive_snapshot, submitted_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
      [
        batchId,
        ps.tenant_id,
        productSpaceId,
        fieldPool.pool_id,
        batchSize,
        source,
        Boolean(ps.sensitive_industry),
        actor.id,
      ],
    );

    const candidateIds: string[] = [];
    for (const item of body.items) {
      const dim = dims.get(item.dimension_id)!;
      const haystack = item.content.toLocaleLowerCase();
      const hits = entries
        .filter((entry) => entry.word && haystack.includes(entry.word.toLocaleLowerCase()))
        .map((entry) => ({
          word: entry.word,
          level: entry.level,
          action: entry.action,
        }));
      const aiRisk = item.ai_risk ?? 'low';
      let riskLevel: string;
      let riskSource: string;
      if (hits.length > 0) {
        riskLevel = hits.reduce(
          (best, hit) => (RISK_RANK[hit.level] ?? 0) > (RISK_RANK[best] ?? 0) ? hit.level : best,
          hits[0]!.level,
        );
        riskSource = 'wordlist';
      } else {
        riskLevel = aiRisk;
        riskSource = 'ai';
      }
      const banned = hits.some((hit) => hit.level === 'critical' && hit.action === 'ban');
      const hasEvidence = Boolean((item.evidence ?? '').trim());
      const status = hasEvidence ? 'pending_review' : 'pending_evidence';
      const evidenceDueAt = hasEvidence
        ? null
        : new Date(now.getTime() + evidenceDays * 86400 * 1000);
      const candidateId = randomUUID();
      candidateIds.push(candidateId);
      const affinity = item.affinity ?? null;
      await client.query(
        `INSERT INTO atom_candidates
           (candidate_id, tenant_id, batch_id, product_space_id, pool_id, dimension_id,
            fid, content, normalized, fact_type, risk_level, risk_source, matched_words,
            affinity, low_affinity, aliases, evidence, evidence_due_at, cluster_id,
            status, submitted_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb,
                 $14, $15, '[]'::jsonb, $16, $17, $18, $19, $20, now())`,
        [
          candidateId,
          ps.tenant_id,
          batchId,
          productSpaceId,
          fieldPool.pool_id,
          item.dimension_id,
          dim.fid,
          item.content,
          normalizeText(item.content),
          item.fact_type ?? null,
          riskLevel,
          riskSource,
          JSON.stringify(hits),
          affinity,
          affinity !== null && affinity < lowAffinityLine,
          item.evidence ?? null,
          evidenceDueAt,
          item.cluster_id ?? null,
          status,
          actor.id,
        ],
      );
      const conflicts: Array<[string, string]> = [];
      if (banned) conflicts.push(['disabled_expression', 'blocked']);
      if (riskLevel === 'high') {
        conflicts.push(['high_risk_single_review', 'pending_gate']);
        if (!hasEvidence) conflicts.push(['evidence_required', 'blocked']);
      }
      for (const [type, conflictStatus] of conflicts) {
        await client.query(
          `INSERT INTO atom_conflicts
             (conflict_id, candidate_id, type, status, detail, created_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, now())`,
          [
            randomUUID(),
            candidateId,
            type,
            conflictStatus,
            JSON.stringify({ risk_level: riskLevel, risk_source: riskSource }),
          ],
        );
      }
      if (status === 'pending_evidence') {
        const openTodo = await client.query(
          `SELECT 1 FROM ops_todos
            WHERE todo_type = 'evidence' AND entity_type = 'atom_candidate'
              AND entity_id = $1 AND status = 'open' LIMIT 1`,
          [candidateId],
        );
        if (openTodo.rows.length === 0) {
          await client.query(
            `INSERT INTO ops_todos
               (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
                assignee_role, detail, due_at, created_at)
             VALUES ($1, $2, 'evidence', 'atom_candidate', $3, 'open', 'operations',
                     $4::jsonb, $5, now())`,
            [
              randomUUID(),
              ps.tenant_id,
              candidateId,
              JSON.stringify({
                reason: 'evidence_missing',
                evidence_due_days: evidenceDays,
              }),
              evidenceDueAt,
            ],
          );
        }
      }
    }

    await appendAudit(client, {
      tenantId: ps.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'atom.batch_submit',
      entityType: 'atom_batch',
      entityId: batchId,
      detail: {
        items: body.items.length,
        batch_size: batchSize,
        source,
        pool_id: fieldPool.pool_id,
      },
      via,
    });

    const rows = await client.query<CandidateRow>(
      `SELECT ${CAND_COLS} FROM atom_candidates
        WHERE batch_id = $1 ORDER BY created_at ASC, candidate_id ASC`,
      [batchId],
    );
    const conflictsResult = await client.query<{
      conflict_id: string;
      candidate_id: string;
      type: string;
      status: string;
      resolved_at: Date | null;
    }>(
      `SELECT conflict_id, candidate_id, type, status, resolved_at
         FROM atom_conflicts WHERE candidate_id = ANY($1)`,
      [candidateIds],
    );
    const conflictsByCandidate = new Map<
      string,
      Array<{
        conflict_id: string;
        candidate_id: string;
        type: string;
        status: string;
        resolved_at: string | null;
      }>
    >();
    for (const conflict of conflictsResult.rows) {
      const list = conflictsByCandidate.get(conflict.candidate_id) ?? [];
      list.push({
        conflict_id: conflict.conflict_id,
        candidate_id: conflict.candidate_id,
        type: conflict.type,
        status: conflict.status,
        resolved_at: iso(conflict.resolved_at),
      });
      conflictsByCandidate.set(conflict.candidate_id, list);
    }
    await client.query('COMMIT');
    return {
      batch_id: batchId,
      batch_size: batchSize,
      source,
      candidates: rows.rows.map((row) => ({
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
        conflicts: conflictsByCandidate.get(row.candidate_id) ?? [],
      })),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
