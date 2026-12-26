import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { deliverSkillRun } from './skill7_delivery.js';
import { skillCandidateView, type SkillCandidateRow } from './skill7_actions.js';

const WF07_SCENES = new Set([
  'PT-CONTENT-GOAL-PLAN',
  'PT-STRUCT-MATCH',
  'PT-TONE-STYLE',
  'PT-CONTENT-GOAL-TAG',
]);

interface AiSelectInput {
  scene: string;
  product_space_id: string;
  slot_id?: string | null | undefined;
  goal?: string | null | undefined;
  body?: string | null | undefined;
  actor: { id: string; roles: string[] };
}

interface SyntheticModelRow {
  model_id: string;
  provider: string;
  capability: string;
  status: string;
  fallback_model_id: string | null;
}

async function assertSyntheticSceneRoute(pool: Pool, scene: string): Promise<void> {
  const route = await pool.query<{ model_id: string }>(
    'SELECT model_id FROM ai_scene_routes WHERE scene = $1',
    [scene],
  );
  const modelId = route.rows[0]?.model_id;
  if (!modelId) throw new AppError(422, `no model route for scene '${scene}'`);
  const modelResult = await pool.query<SyntheticModelRow>(
    `SELECT model_id, provider, capability, status, fallback_model_id
       FROM ai_models WHERE model_id = $1`,
    [modelId],
  );
  let model = modelResult.rows[0];
  if (!model) throw new AppError(422, `routed model ${modelId} missing`);
  if (model.status !== 'active') {
    if (model.fallback_model_id) {
      const fallback = await pool.query<SyntheticModelRow>(
        `SELECT model_id, provider, capability, status, fallback_model_id
           FROM ai_models WHERE model_id = $1`,
        [model.fallback_model_id],
      );
      if (fallback.rows[0] && fallback.rows[0].status === 'active') model = fallback.rows[0];
      else throw new AppError(409, `model for scene '${scene}' disabled without active fallback`);
    } else {
      throw new AppError(409, `model for scene '${scene}' disabled without active fallback`);
    }
  }
  if (model.capability !== 'chat') {
    throw new AppError(
      422,
      `model routed to scene '${scene}' has capability '${model.capability}', expected 'chat'`,
    );
  }
  if (model.provider !== 'synthetic') {
    throw new AppError(
      422,
      `scene '${scene}' is routed to provider '${model.provider}'; real LLM invocation is not migrated yet`,
    );
  }
}

function buildSyntheticOutput(scene: string, variables: Record<string, unknown>): Record<string, unknown> {
  if (scene === 'PT-CONTENT-GOAL-PLAN') {
    if (!variables.profile_snapshot) return { goals: [] };
    const goals = Array.isArray(variables.available_goals) ? variables.available_goals : [];
    const confidences = [0.92, 0.85, 0.78];
    return {
      goals: goals.slice(0, 3).map((goal, index) => ({ goal, confidence: confidences[index] })),
    };
  }
  if (scene === 'PT-STRUCT-MATCH') {
    const structs = Array.isArray(variables.available_struct) ? variables.available_struct : [];
    const slot = variables.slot as Record<string, unknown> | undefined;
    const partial = !slot || slot.chars_max == null;
    const confidences = [0.9, 0.82];
    return {
      structures: structs.slice(0, 2).map((structure, index) => ({
        structure, confidence: confidences[index], partial,
      })),
    };
  }
  if (scene === 'PT-TONE-STYLE') {
    if (!variables.goal) return { error: 'goal_required' };
    const tones = Array.isArray(variables.available_tone) ? variables.available_tone : [];
    const styles = Array.isArray(variables.available_style) ? variables.available_style : [];
    if (!tones.length || !styles.length) return { error: 'pool_dictionary_missing' };
    return { tone: tones[0], style: styles[0] };
  }
  if (scene === 'PT-CONTENT-GOAL-TAG') {
    if (!variables.body) return { error: 'content_required' };
    const goals = Array.isArray(variables.available_goals) ? variables.available_goals : [];
    const goal = variables.goal;
    if (!goal || !goals.includes(goal)) return { error: 'goal_not_in_dictionary' };
    return { goal, confirmed: true, confidence: 0.88 };
  }
  return { error: 'unsupported_scene' };
}

export async function suggestAiSelect(pool: Pool, body: AiSelectInput) {
  if (!WF07_SCENES.has(body.scene)) throw new AppError(422, `unsupported ai-select scene: ${body.scene}`);
  if (!body.actor.roles.includes('operations')) {
    throw new AppError(403, 'requires one of roles: operations');
  }
  const psResult = await pool.query<{
    tenant_id: string; profile_snapshot: unknown; industry_tag: string | null; sensitive_industry: boolean;
  }>(
    `SELECT tenant_id, profile_snapshot, industry_tag, sensitive_industry
       FROM product_spaces WHERE product_space_id = $1`,
    [body.product_space_id],
  );
  const ps = psResult.rows[0];
  if (!ps) throw new AppError(404, 'product space not found');

  const goalResult = await pool.query<{ code: string }>(
    "SELECT code FROM content_goals WHERE status = 'active' ORDER BY code",
  );
  const availableGoals = goalResult.rows.map((row) => row.code);
  const poolResult = await pool.query<{ pool: string; options: unknown }>(
    "SELECT pool, options FROM pool_options WHERE pool = ANY($1) AND status = 'active'",
    [['struct', 'tone', 'style']],
  );
  const poolOptions: Record<string, string[]> = { struct: [], tone: [], style: [] };
  for (const row of poolResult.rows) {
    if (Array.isArray(row.options)) poolOptions[row.pool] = row.options.map((item) => String(item));
  }

  const variables: Record<string, unknown> = {
    profile_snapshot: ps.profile_snapshot,
    platform: '',
    industry_tag: ps.industry_tag ?? '',
    sensitive: ps.sensitive_industry,
    available_goals: availableGoals,
    available_struct: poolOptions.struct,
    available_tone: poolOptions.tone,
    available_style: poolOptions.style,
  };
  if (body.slot_id) {
    const slotResult = await pool.query<{
      slot_id: string; platform: string; code: string; chars_max: number | null;
      dur_min: number | null; dur_max: number | null; traffic: unknown; safe: unknown;
      conv: unknown; load: unknown;
    }>(
      `SELECT slot_id, platform, code, chars_max, dur_min, dur_max, traffic, safe, conv, load
         FROM publish_slots WHERE slot_id = $1`,
      [body.slot_id],
    );
    const slot = slotResult.rows[0];
    if (!slot) throw new AppError(404, 'publish slot not found');
    variables.slot = slot;
    variables.platform = slot.platform;
  } else {
    variables.slot = {};
  }
  if (body.goal) variables.goal = body.goal;
  if (body.body) variables.body = body.body;

  await assertSyntheticSceneRoute(pool, body.scene);
  if (body.scene === 'PT-TONE-STYLE' && !body.goal) {
    throw new AppError(422, 'prompt template variable missing: goal');
  }
  if (body.scene === 'PT-CONTENT-GOAL-TAG') {
    if (!body.body) throw new AppError(422, 'prompt template variable missing: body');
    if (!body.goal) throw new AppError(422, 'prompt template variable missing: goal');
  }
  const output = buildSyntheticOutput(body.scene, variables);
  if (output.error) {
    throw new AppError(422, `ai-select scene ${body.scene} rejected: ${String(output.error)}`);
  }
  const delivered = await deliverSkillRun(
    pool,
    {
      skill_id: body.scene,
      wf_id: 'WF-07',
      product_space_id: body.product_space_id,
      input: variables,
      output,
      candidates: [{ target_type: 'package_draft', payload: output }],
    },
    body.actor,
    'declared',
  );
  const candidatesResult = await pool.query<SkillCandidateRow>(
    `SELECT candidate_id, run_id, candidate_index, skill_id, wf_id, tenant_id,
            product_space_id, intake_id, target_type, payload, state, applied_refs,
            human_modified, review_note, reviewed_by, reviewed_at, created_at
       FROM skill_candidates WHERE run_id = $1 ORDER BY candidate_index`,
    [delivered.run.run_id],
  );
  return {
    run: delivered.run,
    candidate_ids: delivered.candidate_ids,
    candidates: candidatesResult.rows.map(skillCandidateView),
  };
}
