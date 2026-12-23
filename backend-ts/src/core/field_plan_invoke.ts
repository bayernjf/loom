import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import type { CredentialVia } from './audit.js';
import { invokeSyntheticScene } from './model_registry/synthetic_invoke.js';
import { deliverSkillRun } from './skill7_delivery.js';

type Actor = { id: string; roles: string[] };

async function knob(pool: Pool, key: string, fallback: number): Promise<number> {
  const result = await pool.query<{ value: unknown }>('SELECT value FROM config_items WHERE key = $1', [key]);
  if (!result.rows[0]) return fallback;
  const value = Number(result.rows[0].value);
  return Number.isFinite(value) ? value : fallback;
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export async function invokeFieldPlan(
  pool: Pool,
  productSpaceId: string,
  body: { target_atom_min?: number | null | undefined; target_atom_max?: number | null | undefined },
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
  if (!ps) throw new AppError(404, 'product space not found');

  const poolResult = await pool.query<{ pool_id: string; gate: string }>(
    'SELECT pool_id, gate FROM field_pools WHERE product_space_id = $1 LIMIT 1',
    [productSpaceId],
  );
  const existingPool = poolResult.rows[0];
  if (existingPool && existingPool.gate !== 'rejected') {
    throw new AppError(409, 'LLM field plan only allowed when no pool exists or the pool was rejected');
  }

  const targetMin = body.target_atom_min ?? await knob(pool, 'fieldpool.target_atom_min', 15);
  const targetMax = body.target_atom_max ?? await knob(pool, 'fieldpool.target_atom_max', 30);
  if (targetMin > targetMax) throw new AppError(409, 'target_atom_min must be <= target_atom_max');
  const dimMin = await knob(pool, 'fieldpool.dim_min', 3);
  const dimMax = await knob(pool, 'fieldpool.dim_max', 8);

  const routesResult = await pool.query<{ route: string; name: string }>(
    'SELECT route, name FROM fp_source_routes WHERE enabled = TRUE ORDER BY sort_order, route',
  );
  const routes = routesResult.rows;
  const enabledRoutes = new Set(routes.map((r) => r.route));
  const activeResult = await pool.query<{ fid: string; field_name: string }>(
    "SELECT fid, field_name FROM g2_fields WHERE status = 'active'",
  );
  const activeFields = activeResult.rows;
  const activeFids = new Set(activeFields.map((f) => f.fid));
  const profile = ps.profile_snapshot && typeof ps.profile_snapshot === 'object' && !Array.isArray(ps.profile_snapshot)
    ? ps.profile_snapshot as Record<string, unknown> : {};
  const profileStrings: Record<string, string> = {};
  for (const [key, value] of Object.entries(profile)) profileStrings[key] = String(value);

  const variables: Record<string, unknown> = {
    product_profile: Object.entries(profile).map(([k, v]) => `- ${k}: ${String(v)}`).join('\n') || '（无）',
    sensitive_industry: ps.sensitive_industry ? '是' : '否',
    industry_tag: ps.industry_tag || '（无）',
    enabled_routes: routes.map((r) => `- ${r.route} | ${r.name}`).join('\n') || '（无）',
    active_g2_fields: activeFields.map((f) => `- ${f.fid} | ${f.field_name}`).join('\n') || '（无）',
    dim_range: `${dimMin}-${dimMax}`,
    target_atom_range: `${targetMin}-${targetMax}`,
    _profile: profileStrings,
    _sensitive: ps.sensitive_industry,
    _industry_tag: ps.industry_tag,
    _routes: routes,
    _active_fields: activeFields,
    _dim_min: dimMin,
    _dim_max: dimMax,
    _target_atom_min: targetMin,
    _target_atom_max: targetMax,
  };

  const invocation = await invokeSyntheticScene(pool, 'DIM-MERGE', variables);
  const parsed = invocation.output;
  const rawMin = parsed.target_atom_min;
  const rawMax = parsed.target_atom_max;
  const rawDims = parsed.dimensions;
  if (rawMin !== targetMin || rawMax !== targetMax) {
    throw new AppError(502, 'upstream model pipeline failed');
  }
  if (!Array.isArray(rawDims) || rawDims.length === 0) {
    throw new AppError(502, 'upstream model pipeline failed');
  }
  if (rawDims.length > dimMax) throw new AppError(502, 'upstream model pipeline failed');

  const dimensions: Array<Record<string, unknown>> = [];
  const seenNames = new Set<string>();
  for (const item of rawDims) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new AppError(502, 'upstream model pipeline failed');
    const raw = item as Record<string, unknown>;
    if (typeof raw.field_name !== 'string' || !raw.field_name.trim()) throw new AppError(502, 'upstream model pipeline failed');
    if (seenNames.has(raw.field_name)) throw new AppError(502, 'upstream model pipeline failed');
    seenNames.add(raw.field_name);
    if (raw.role !== 'product_attribute' && raw.role !== 'risk_control') throw new AppError(502, 'upstream model pipeline failed');
    if (typeof raw.source_route !== 'string' || !enabledRoutes.has(raw.source_route)) throw new AppError(502, 'upstream model pipeline failed');
    if (!isNumber(raw.confidence) || raw.confidence < 0 || raw.confidence > 1) throw new AppError(502, 'upstream model pipeline failed');
    if (typeof raw.source_ref !== 'string' || !raw.source_ref.trim()) throw new AppError(502, 'upstream model pipeline failed');
    const dim: Record<string, unknown> = {
      field_name: raw.field_name,
      role: raw.role,
      source_route: raw.source_route,
      confidence: raw.confidence,
      source_ref: raw.source_ref.trim(),
    };
    if (raw.fid !== undefined && raw.fid !== null) {
      if (typeof raw.fid !== 'string' || raw.fid === '-' || !activeFids.has(raw.fid)) {
        throw new AppError(502, 'upstream model pipeline failed');
      }
      dim.fid = raw.fid;
    }
    if (raw.similarity !== undefined && raw.similarity !== null) {
      if (!isNumber(raw.similarity) || raw.similarity < 0 || raw.similarity > 1) throw new AppError(502, 'upstream model pipeline failed');
      dim.similarity = raw.similarity;
    }
    if (raw.related_fid !== undefined && raw.related_fid !== null) {
      if (typeof raw.related_fid !== 'string' || !raw.related_fid.trim()) throw new AppError(502, 'upstream model pipeline failed');
      dim.related_fid = raw.related_fid.trim();
    }
    if (typeof raw.definition === 'string' && raw.definition.trim()) dim.definition = raw.definition.trim();
    dimensions.push(dim);
  }

  const payload = { target_atom_min: targetMin, target_atom_max: targetMax, dimensions };
  const delivered = await deliverSkillRun(
    pool,
    {
      skill_id: 'DIM-MERGE',
      product_space_id: productSpaceId,
      input: {
        profile_key_count: Object.keys(profile).length,
        sensitive_industry: ps.sensitive_industry,
        enabled_route_count: routes.length,
        active_g2_field_count: activeFids.size,
        dimension_count: dimensions.length,
      },
      output: payload,
      candidates: [{ target_type: 'field_plan', payload }],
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
    candidates: delivered.candidate_ids.map((candidateId) => ({
      candidate_id: candidateId,
      state: 'pending_review',
      target_type: 'field_plan',
    })),
  };
}
