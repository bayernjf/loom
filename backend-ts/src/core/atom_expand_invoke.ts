import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import type { CredentialVia } from './audit.js';
import { invokeSyntheticEmbedding, invokeSyntheticScene } from './model_registry/synthetic_invoke.js';
import { deliverSkillRun } from './skill7_delivery.js';

type Actor = { id: string; roles: string[] };

function normalizeText(text: string): string {
  return text.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function maxAffinity(vector: number[], basis: number[][]): number | null {
  if (!basis.length) return null;
  return Math.round(Math.max(...basis.map((other) => cosine(vector, other))) * 1_000_000) / 1_000_000;
}

function assignClusters(vectors: number[][], labels: string[], threshold: number): Array<string | null> {
  const n = vectors.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    let x = i;
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  const union = (i: number, j: number) => {
    const ri = find(i);
    const rj = find(j);
    if (ri !== rj) parent[rj] = ri;
  };
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (labels[i] !== labels[j]) continue;
      if (cosine(vectors[i]!, vectors[j]!) >= threshold) union(i, j);
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(i);
    groups.set(root, list);
  }
  const out: Array<string | null> = new Array<string | null>(n).fill(null);
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const id = randomUUID();
    for (const idx of members) out[idx] = id;
  }
  return out;
}

function parseEmbedding(value: unknown): number[] | null {
  if (Array.isArray(value)) return value.map(Number);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed.map(Number) : null;
    } catch {
      return null;
    }
  }
  return null;
}

async function knob(pool: Pool, key: string, fallback: number): Promise<number> {
  const result = await pool.query<{ value: unknown }>('SELECT value FROM config_items WHERE key = $1', [key]);
  if (!result.rows[0]) return fallback;
  const value = Number(result.rows[0].value);
  return Number.isFinite(value) ? value : fallback;
}

export async function invokeAtomExpand(
  pool: Pool,
  productSpaceId: string,
  body: { batch_size?: number | null | undefined },
  actor: Actor,
  via: CredentialVia,
) {
  if (!actor.roles.includes('operations')) throw new AppError(403, 'requires one of roles: operations');
  const psResult = await pool.query<{
    product_space_id: string; tenant_id: string; sensitive_industry: boolean;
    industry_tag: string | null; profile_snapshot: unknown;
  }>(
    `SELECT product_space_id, tenant_id, sensitive_industry, industry_tag, profile_snapshot
       FROM product_spaces WHERE product_space_id = $1`,
    [productSpaceId],
  );
  const ps = psResult.rows[0];
  if (!ps) throw new AppError(404, productSpaceId);

  const poolResult = await pool.query<{
    pool_id: string; gate: string; target_atom_min: number; target_atom_max: number;
  }>(
    `SELECT pool_id, gate, target_atom_min, target_atom_max
       FROM field_pools WHERE product_space_id = $1 LIMIT 1`,
    [productSpaceId],
  );
  const fieldPool = poolResult.rows[0];
  if (!fieldPool) throw new AppError(404, 'field pool not found');
  if (fieldPool.gate !== 'approved') {
    throw new AppError(409, 'atoms LLM expand only under an approved FieldPool');
  }
  const approvedResult = await pool.query<{
    content: string; dimension_id: string | null; embedding: unknown;
  }>(
    `SELECT content, dimension_id, embedding
       FROM product_atom_instances
      WHERE product_space_id = $1 AND status IN ('approved', 'frozen')
      ORDER BY created_at`,
    [productSpaceId],
  );
  const approvedAtoms = approvedResult.rows;
  if (approvedAtoms.length >= Number(fieldPool.target_atom_max)) {
    throw new AppError(409, `approved atoms ${approvedAtoms.length} reached target ${fieldPool.target_atom_max} (Q15)`);
  }

  const dimsResult = await pool.query<{
    dimension_id: string; field_name: string; fid: string | null; definition: string | null;
  }>(
    `SELECT dimension_id, field_name, fid, definition
       FROM fp_dimensions
      WHERE pool_id = $1 AND status = 'selected'
      ORDER BY sort_order, dimension_id`,
    [fieldPool.pool_id],
  );
  const dims = dimsResult.rows;
  const selected = new Map(dims.map((d) => [d.dimension_id, d]));
  const batchSize = body.batch_size ?? (
    ps.sensitive_industry
      ? await knob(pool, 'atom.batch_size_sensitive', 20)
      : await knob(pool, 'atom.batch_size_default', 50)
  );
  const profile = ps.profile_snapshot && typeof ps.profile_snapshot === 'object' && !Array.isArray(ps.profile_snapshot)
    ? ps.profile_snapshot as Record<string, unknown> : {};
  const variables: Record<string, unknown> = {
    product_profile: Object.entries(profile).map(([k, v]) => `- ${k}: ${String(v)}`).join('\n') || '（无）',
    sensitive_industry: ps.sensitive_industry ? '是' : '否',
    batch_size: String(batchSize),
    selected_dimensions: dims.map((d) => `- ${d.dimension_id} | ${d.field_name}${d.fid ? ` | fid=${d.fid}` : ''}${d.definition ? ` | ${d.definition}` : ''}`).join('\n') || '（无）',
    approved_atoms: approvedAtoms.map((a) => `- ${a.dimension_id} | ${a.content}`).join('\n') || '（无）',
    target_range: `${fieldPool.target_atom_min}-${fieldPool.target_atom_max}`,
    _batch_size: batchSize,
    _selected_dims: dims.map((d) => ({ dimension_id: d.dimension_id, field_name: d.field_name })),
  };

  const invocation = await invokeSyntheticScene(pool, 'CONFLICT-PRECHECK', variables);
  const parsed = invocation.output;
  const rawSize = parsed.batch_size;
  const rawItems = parsed.items;
  if (rawSize !== batchSize || !Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > batchSize) {
    throw new AppError(502, 'upstream model pipeline failed');
  }
  const items: Array<Record<string, unknown>> = [];
  const seenNorm = new Set<string>();
  const riskLevels = new Set(['critical', 'high', 'medium', 'low']);
  const factTypes = new Set(['capacity', 'ingredient', 'concentration', 'wart_type', 'brand']);
  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) throw new AppError(502, 'upstream model pipeline failed');
    const raw = rawItem as Record<string, unknown>;
    if (typeof raw.content !== 'string' || !raw.content.trim()) throw new AppError(502, 'upstream model pipeline failed');
    const content = raw.content.trim();
    const norm = normalizeText(content);
    if (seenNorm.has(norm)) throw new AppError(502, 'upstream model pipeline failed');
    seenNorm.add(norm);
    if (typeof raw.dimension_id !== 'string' || !selected.has(raw.dimension_id)) throw new AppError(502, 'upstream model pipeline failed');
    if (typeof raw.ai_risk !== 'string' || !riskLevels.has(raw.ai_risk)) throw new AppError(502, 'upstream model pipeline failed');
    const item: Record<string, unknown> = { content, dimension_id: raw.dimension_id, ai_risk: raw.ai_risk };
    if (raw.fact_type !== undefined && raw.fact_type !== null) {
      if (typeof raw.fact_type !== 'string' || !factTypes.has(raw.fact_type)) throw new AppError(502, 'upstream model pipeline failed');
      item.fact_type = raw.fact_type;
    }
    if (raw.evidence !== undefined && raw.evidence !== null) {
      if (typeof raw.evidence !== 'string' || !raw.evidence.trim()) throw new AppError(502, 'upstream model pipeline failed');
      item.evidence = raw.evidence.trim();
    }
    items.push(item);
  }

  const basisVectors: Record<string, number[][]> = {};
  const basisTexts: string[] = [];
  const basisDimOf: string[] = [];
  for (const atom of approvedAtoms) {
    const vector = parseEmbedding(atom.embedding);
    if (vector && atom.dimension_id) {
      (basisVectors[atom.dimension_id] ??= []).push(vector);
      basisTexts.push(atom.content);
      basisDimOf.push(atom.dimension_id);
    }
  }
  const embedding = await invokeSyntheticEmbedding(
    pool, 'ATOM-AFFINITY', [...items.map((item) => String(item.content)), ...basisTexts],
  );
  if (embedding.vectors.length !== items.length + basisTexts.length) {
    throw new AppError(502, 'upstream model pipeline failed');
  }
  for (const vector of embedding.vectors) {
    if (vector.length !== 1536) throw new AppError(502, 'upstream model pipeline failed');
  }
  const itemVectors = embedding.vectors.slice(0, items.length);
  const existingBasis: Record<string, number[][]> = {};
  embedding.vectors.slice(items.length).forEach((vector, index) => {
    const dimId = basisDimOf[index]!;
    (existingBasis[dimId] ??= []).push(vector);
  });
  const clusterLine = await knob(pool, 'atom.cluster_line', 0.9);
  const clusters = assignClusters(itemVectors, items.map((item) => String(item.dimension_id)), clusterLine);
  const embeddingsByNorm: Record<string, number[]> = {};
  items.forEach((item, index) => {
    const vector = itemVectors[index]!;
    item.affinity = maxAffinity(vector, existingBasis[String(item.dimension_id)] ?? []);
    item.cluster_id = clusters[index] ?? null;
    embeddingsByNorm[normalizeText(String(item.content))] = vector;
  });

  const payload = { batch_size: batchSize, items };
  const candidatePayload = { ...payload, _embeddings: embeddingsByNorm };
  const delivered = await deliverSkillRun(
    pool,
    {
      skill_id: 'CONFLICT-PRECHECK',
      product_space_id: productSpaceId,
      input: {
        profile_key_count: Object.keys(profile).length,
        sensitive_industry: ps.sensitive_industry,
        selected_dimension_count: dims.length,
        approved_atom_count: approvedAtoms.length,
        approved_embedding_count: basisTexts.length,
        target_atom_min: fieldPool.target_atom_min,
        target_atom_max: fieldPool.target_atom_max,
        batch_size: batchSize,
        chat_scene: 'CONFLICT-PRECHECK',
        embedding_scene: 'ATOM-AFFINITY',
        embedding_model_id: embedding.model_id,
      },
      output: payload,
      candidates: [{ target_type: 'atom_batch', payload: candidatePayload }],
      input_tokens: 2,
      output_tokens: 1,
      source: 'llm_auto',
      model_id: invocation.model_id,
      input_cost: 0,
      output_cost: 0,
      currency_code: 'USD',
    },
    actor,
    via,
  );
  return {
    run_id: delivered.run.run_id,
    source: delivered.run.source,
    model_id: invocation.model_id,
    input_tokens: delivered.run.input_tokens ?? 2,
    output_tokens: delivered.run.output_tokens ?? 1,
    candidates: delivered.candidate_ids.map((candidateId) => ({
      candidate_id: candidateId,
      state: 'pending_review',
      target_type: 'atom_batch',
    })),
  };
}
