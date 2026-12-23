import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import type { CredentialVia } from './audit.js';
import { invokeSyntheticScene } from './model_registry/synthetic_invoke.js';
import { deliverSkillRun } from './skill7_delivery.js';

type Actor = { id: string; roles: string[] };

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

async function knob(pool: Pool, key: string, fallback: number): Promise<number> {
  const result = await pool.query<{ value: unknown }>('SELECT value FROM config_items WHERE key = $1', [key]);
  if (!result.rows[0]) return fallback;
  const value = Number(result.rows[0].value);
  return Number.isFinite(value) ? value : fallback;
}

export async function invokeC1Recognition(
  pool: Pool,
  intakeId: string,
  actor: Actor,
  via: CredentialVia,
) {
  if (!actor.roles.includes('operations')) throw new AppError(403, 'requires one of roles: operations');
  const intakeResult = await pool.query<{ status: string; profile: unknown }>(
    'SELECT status, profile FROM product_intake_applications WHERE intake_id = $1',
    [intakeId],
  );
  const intake = intakeResult.rows[0];
  if (!intake) throw new AppError(404, `intake ${intakeId} not found`);
  if (intake.status !== 'ai_recognizing') {
    throw new AppError(409, `LLM recognition only allowed in ai_recognizing, current ${intake.status}`);
  }
  const weightsResult = await pool.query<{ signal: string }>(
    'SELECT signal FROM c1_signal_weights WHERE enabled = TRUE ORDER BY signal',
  );
  const signalKeys = weightsResult.rows.map((row) => row.signal);
  if (!signalKeys.length) throw new AppError(422, 'no enabled c1 signal weights configured');
  const categoriesResult = await pool.query<{ category_id: string; name: string }>(
    "SELECT category_id, name FROM g1_categories WHERE status = 'active'",
  );
  const categoryOptions = categoriesResult.rows;
  const profile = intake.profile && typeof intake.profile === 'object' && !Array.isArray(intake.profile)
    ? intake.profile as Record<string, unknown> : {};
  const variables: Record<string, unknown> = {
    product_profile: JSON.stringify(profile, null, 2),
    signal_keys: signalKeys.map((key) => `- ${key}`).join('\n'),
    category_options: categoryOptions.map((opt) => `- ${opt.category_id} ${opt.name}`).join('\n')
      || '（无可用类目，candidates 给空数组）',
    _profile: profile,
    _signal_keys: signalKeys,
    _category_options: categoryOptions,
  };
  const invocation = await invokeSyntheticScene(pool, 'CAT-RECOG', variables);
  const parsed = invocation.output;
  const rawSignals = parsed.signals;
  const rawCandidates = parsed.candidates ?? [];
  if (!rawSignals || typeof rawSignals !== 'object' || Array.isArray(rawSignals)
    || Object.keys(rawSignals).length === 0) {
    throw new AppError(502, 'upstream model pipeline failed');
  }
  const unknown = Object.keys(rawSignals).filter((key) => !signalKeys.includes(key)).sort();
  if (unknown.length) throw new AppError(502, 'upstream model pipeline failed');
  const signals: Record<string, number> = {};
  for (const [key, value] of Object.entries(rawSignals)) {
    if (!isNumber(value) || value < 0 || value > 1) throw new AppError(502, 'upstream model pipeline failed');
    signals[key] = value;
  }
  if (!Array.isArray(rawCandidates)) throw new AppError(502, 'upstream model pipeline failed');
  const optionIds = new Set(categoryOptions.map((opt) => opt.category_id));
  const candidates: Array<{ category_id: string; conf: number }> = [];
  for (const item of rawCandidates) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new AppError(502, 'upstream model pipeline failed');
    const raw = item as Record<string, unknown>;
    if (typeof raw.category_id !== 'string' || !optionIds.has(raw.category_id)) throw new AppError(502, 'upstream model pipeline failed');
    if (!isNumber(raw.conf) || raw.conf < 0 || raw.conf > 1) throw new AppError(502, 'upstream model pipeline failed');
    candidates.push({ category_id: raw.category_id, conf: raw.conf });
  }
  const payload: Record<string, unknown> = { signals, candidates };
  if (typeof parsed.industry === 'string' && parsed.industry) payload.industry = parsed.industry;
  const delivered = await deliverSkillRun(
    pool,
    {
      skill_id: 'CAT-RECOG',
      intake_id: intakeId,
      input: { profile_fields: Object.keys(profile).sort(), category_options: categoryOptions.length },
      output: payload,
      candidates: [{ target_type: 'c1_recognition', payload }],
      confidence: candidates.length ? Math.max(...candidates.map((c) => c.conf)) : null,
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
      candidate_id: candidateId, state: 'pending_review', target_type: 'c1_recognition',
    })),
  };
}

export async function invokeC7Resolve(
  pool: Pool,
  intakeId: string,
  body: { category_id: string; required_fids: string[] },
  actor: Actor,
  via: CredentialVia,
) {
  if (!actor.roles.includes('operations')) throw new AppError(403, 'requires one of roles: operations');
  const intakeResult = await pool.query<{ status: string }>(
    'SELECT status FROM product_intake_applications WHERE intake_id = $1', [intakeId],
  );
  const intake = intakeResult.rows[0];
  if (!intake) throw new AppError(404, `intake ${intakeId} not found`);
  if (intake.status !== 'ai_recognizing') {
    throw new AppError(409, `LLM C7 resolve only allowed in ai_recognizing, current ${intake.status}`);
  }
  const categoryResult = await pool.query<{
    category_id: string; name: string; parent_id: string | null; status: string;
  }>(
    'SELECT category_id, name, parent_id, status FROM g1_categories WHERE category_id = $1',
    [body.category_id],
  );
  const category = categoryResult.rows[0];
  if (!category) throw new AppError(404, `category ${body.category_id} not found`);
  if (category.status !== 'active') {
    throw new AppError(409, `category ${body.category_id} is ${category.status}, only active category is resolvable`);
  }
  const requiredFids = [...new Set(body.required_fids)];
  for (const fid of requiredFids) {
    if (!fid || fid === '-') throw new AppError(422, `illegal fid ${JSON.stringify(fid)}: every field must carry a real G2 fid`);
  }
  const ownTemplate = await pool.query<{ field_list: unknown }>(
    "SELECT field_list FROM g1_category_templates WHERE category_id = $1 AND status = 'approved'",
    [body.category_id],
  );
  const ownFields = Array.isArray(ownTemplate.rows[0]?.field_list)
    ? (ownTemplate.rows[0]!.field_list as unknown[]).map(String) : [];
  const siblingResult = await pool.query<{ category_id: string }>(
    `SELECT c.category_id
       FROM g1_categories c
       JOIN g1_category_templates t ON t.category_id = c.category_id
      WHERE c.parent_id IS NOT DISTINCT FROM $2
        AND c.category_id <> $1
        AND t.status = 'approved'
      ORDER BY c.product_count DESC
      LIMIT 1`,
    [body.category_id, category.parent_id],
  );
  const approvedSiblingCount = siblingResult.rows[0] ? 1 : 0;
  const activeResult = await pool.query<{ fid: string; field_name: string }>(
    "SELECT fid, field_name FROM g2_fields WHERE status = 'active'",
  );
  const activeRows = activeResult.rows;
  const activeFids = activeRows.map((row) => row.fid);
  const activeSet = new Set(activeFids);
  const floor = await knob(pool, 'c1.layer3_coverage_floor', 0.6);
  const matched = requiredFids.filter((fid) => activeSet.has(fid));
  const missing = requiredFids.filter((fid) => !activeSet.has(fid));
  const ratio = requiredFids.length === 0 ? 1 : Math.round((matched.length / requiredFids.length) * 10000) / 10000;
  const nameOf = new Map(activeRows.map((row) => [row.fid, row.field_name]));
  const variables: Record<string, unknown> = {
    category: `- ${category.category_id} | ${category.name}`,
    required_fids: requiredFids.map((fid) => `- ${fid}`).join('\n') || '（无）',
    own_template: ownFields.length ? ownFields.join(', ') : '（无 approved 模板）',
    sibling_summary: approvedSiblingCount
      ? `${approvedSiblingCount} 个 approved 兄弟模板` : '0（无 approved 兄弟模板）',
    coverage_floor: String(floor),
    g2_coverage: `覆盖率 ${ratio}（matched=${matched.join(', ') || '无'}；未覆盖=${missing.join(', ') || '无'}）\nactive G2 字段：\n`
      + activeFids.map((fid) => `- ${fid} | ${nameOf.get(fid)}`).join('\n'),
    _category_id: category.category_id,
    _required_fids: requiredFids,
    _active_fids: activeFids,
  };
  const invocation = await invokeSyntheticScene(pool, 'TYPE-MATCH', variables);
  const parsed = invocation.output;
  if (parsed.category_id !== category.category_id) throw new AppError(502, 'upstream model pipeline failed');
  if (!Array.isArray(parsed.required_fids) || !parsed.required_fids.every((f) => typeof f === 'string')) {
    throw new AppError(502, 'upstream model pipeline failed');
  }
  const rawRequired = parsed.required_fids as string[];
  if (rawRequired.length !== requiredFids.length || new Set(rawRequired).size !== new Set(requiredFids).size
    || rawRequired.some((fid) => !requiredFids.includes(fid))) {
    throw new AppError(502, 'upstream model pipeline failed');
  }
  if (!Array.isArray(parsed.l4_proposals)) throw new AppError(502, 'upstream model pipeline failed');
  const proposals: Array<Record<string, unknown>> = [];
  const seenNames = new Set<string>();
  for (const item of parsed.l4_proposals) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new AppError(502, 'upstream model pipeline failed');
    const raw = item as Record<string, unknown>;
    if (typeof raw.field_name !== 'string' || !raw.field_name.trim()) throw new AppError(502, 'upstream model pipeline failed');
    if (raw.fid === '-') throw new AppError(502, 'upstream model pipeline failed');
    if (seenNames.has(raw.field_name)) throw new AppError(502, 'upstream model pipeline failed');
    seenNames.add(raw.field_name);
    const proposal: Record<string, unknown> = { field_name: raw.field_name };
    if (typeof raw.definition === 'string' && raw.definition.trim()) proposal.definition = raw.definition;
    proposals.push(proposal);
  }
  const payload = { category_id: category.category_id, required_fids: requiredFids, l4_proposals: proposals };
  const delivered = await deliverSkillRun(
    pool,
    {
      skill_id: 'TYPE-MATCH',
      intake_id: intakeId,
      input: {
        category_id: category.category_id,
        required_fid_count: requiredFids.length,
        l3_coverage: ratio,
        l3_floor: floor,
        approved_sibling_count: approvedSiblingCount,
      },
      output: payload,
      candidates: [{ target_type: 'c7_layer4', payload }],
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
      candidate_id: candidateId, state: 'pending_review', target_type: 'c7_layer4',
    })),
  };
}
