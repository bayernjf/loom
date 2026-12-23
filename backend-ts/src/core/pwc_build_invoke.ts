import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import type { CredentialVia } from './audit.js';
import { invokeSyntheticScene } from './model_registry/synthetic_invoke.js';
import { getPoolConfig } from './product_space_config.js';
import { deliverSkillRun } from './skill7_delivery.js';

type Actor = { id: string; roles: string[] };

async function knob(pool: Pool, key: string, fallback: number): Promise<number> {
  const result = await pool.query<{ value: unknown }>('SELECT value FROM config_items WHERE key = $1', [key]);
  if (!result.rows[0]) return fallback;
  const value = Number(result.rows[0].value);
  return Number.isFinite(value) ? value : fallback;
}

export async function invokePwcBuildInternal(
  pool: Pool,
  productSpaceId: string,
  actor: Actor,
  via: CredentialVia,
  options: { restockRequestId?: string | null | undefined; requireOperations?: boolean | undefined } = {},
) {
  if (options.requireOperations !== false && !actor.roles.includes('operations')) {
    throw new AppError(403, 'requires one of roles: operations');
  }
  const psResult = await pool.query<{ product_space_id: string; tenant_id: string }>(
    'SELECT product_space_id, tenant_id FROM product_spaces WHERE product_space_id = $1',
    [productSpaceId],
  );
  const ps = psResult.rows[0];
  if (!ps) throw new AppError(404, 'product space not found');
  const poolResult = await pool.query<{ pool_id: string; gate: string }>(
    'SELECT pool_id, gate FROM field_pools WHERE product_space_id = $1 LIMIT 1',
    [productSpaceId],
  );
  const fieldPool = poolResult.rows[0];
  if (!fieldPool || fieldPool.gate !== 'approved') {
    throw new AppError(409, 'PWC LLM build requires an approved FieldPool');
  }
  const atomsResult = await pool.query<{ atom_id: string; dimension_id: string | null; content: string }>(
    `SELECT atom_id, dimension_id, content
       FROM product_atom_instances
      WHERE product_space_id = $1 AND tenant_id = $2 AND status = 'approved'`,
    [productSpaceId, ps.tenant_id],
  );
  const atoms = atomsResult.rows;
  const dimOf = new Map(atoms.map((atom) => [atom.atom_id, atom.dimension_id]));
  const dims = new Set(atoms.map((atom) => atom.dimension_id).filter((d): d is string => Boolean(d)));
  if (dims.size < 2) {
    throw new AppError(409, 'PWC LLM build requires approved atoms spanning at least two field dimensions');
  }
  const goalsResult = await pool.query<{ code: string }>(
    "SELECT code FROM content_goals WHERE status = 'active'",
  );
  const activeGoals = goalsResult.rows.map((row) => row.code);
  const goalSet = new Set(activeGoals);
  const poolConfig = await getPoolConfig(pool, productSpaceId);
  const readyResult = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM condition_packages
      WHERE product_space_id = $1 AND gate_status = 'approved' AND status = 'ready'`,
    [productSpaceId],
  );
  const readyCount = Number(readyResult.rows[0]?.count ?? 0);
  const batchLimit = await knob(pool, 'pwc.funnel_batch_limit', 50);
  const variables: Record<string, unknown> = {
    approved_atoms: atoms.map((a) => `- ${a.atom_id} | ${a.dimension_id} | ${a.content}`).join('\n'),
    active_goals: activeGoals.map((code) => `- ${code}`).join('\n') || '（无）',
    capacity: poolConfig.capacity === null ? 'null' : String(poolConfig.capacity),
    ready_count: String(readyCount),
    target_platforms: poolConfig.target_platforms.join(', ') || '（未配置）',
    batch_limit: String(batchLimit),
    _approved_atoms: atoms.map((a) => ({ atom_id: a.atom_id, dimension_id: a.dimension_id })),
    _active_goals: activeGoals,
  };
  const invocation = await invokeSyntheticScene(pool, 'PWC-BUILDER', variables);
  const parsed = invocation.output;
  const rawCombos = parsed.combos;
  if (!Array.isArray(rawCombos) || rawCombos.length === 0 || rawCombos.length > batchLimit) {
    throw new AppError(502, 'upstream model pipeline failed');
  }
  const combos: Array<{ atom_ids: string[]; goals: string[] }> = [];
  const seen = new Set<string>();
  for (const item of rawCombos) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new AppError(502, 'upstream model pipeline failed');
    const raw = item as Record<string, unknown>;
    if (!Array.isArray(raw.atom_ids) || raw.atom_ids.length === 0) throw new AppError(502, 'upstream model pipeline failed');
    const atomIds = raw.atom_ids.map(String);
    if (new Set(atomIds).size < 2 || new Set(atomIds).size !== atomIds.length) {
      throw new AppError(502, 'upstream model pipeline failed');
    }
    if (atomIds.some((id) => !dimOf.has(id))) throw new AppError(502, 'upstream model pipeline failed');
    const comboDims = new Set(atomIds.map((id) => dimOf.get(id)).filter((d): d is string => Boolean(d)));
    if (comboDims.size < 2) throw new AppError(502, 'upstream model pipeline failed');
    const rawGoals = raw.goals ?? [];
    if (!Array.isArray(rawGoals)) throw new AppError(502, 'upstream model pipeline failed');
    const goals = rawGoals.map(String);
    if (goals.some((goal) => !goalSet.has(goal))) throw new AppError(502, 'upstream model pipeline failed');
    const key = [...atomIds].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    combos.push({ atom_ids: atomIds, goals });
  }
  if (!combos.length) throw new AppError(502, 'upstream model pipeline failed');
  const runInput: Record<string, unknown> = {
    approved_atom_count: atoms.length,
    dimension_count: dims.size,
    active_goal_count: activeGoals.length,
    capacity: poolConfig.capacity,
    ready_count: readyCount,
  };
  if (options.restockRequestId) runInput.restock_request_id = options.restockRequestId;
  const delivered = await deliverSkillRun(
    pool,
    {
      skill_id: 'PWC-BUILDER',
      product_space_id: productSpaceId,
      input: runInput,
      output: { combos },
      candidates: combos.map((combo) => ({ target_type: 'pwc_combo', payload: { combos: [combo] } })),
      input_tokens: 1,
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
    input_tokens: delivered.run.input_tokens ?? 1,
    output_tokens: delivered.run.output_tokens ?? 1,
    candidate_ids: delivered.candidate_ids,
    candidates: delivered.candidate_ids.map((candidateId) => ({
      candidate_id: candidateId, state: 'pending_review', target_type: 'pwc_combo',
    })),
  };
}

export async function invokePwcBuild(
  pool: Pool,
  productSpaceId: string,
  actor: Actor,
  via: CredentialVia,
) {
  return invokePwcBuildInternal(pool, productSpaceId, actor, via, { requireOperations: true });
}
