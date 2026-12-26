import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool, PoolClient } from 'pg';
import { parse as parseYaml } from 'yaml';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';

type Actor = { id: string; roles: string[] };
type JsonObject = Record<string, unknown>;

interface WorkflowStep {
  skill_id: string;
  produces_candidates?: boolean;
  candidate_target?: string;
  single_candidate?: boolean;
}
export interface Workflow {
  wf_id: string;
  skills?: WorkflowStep[];
  gates?: Array<{ channel?: string; role?: string }>;
}
interface SkillDef {
  skill_id: string;
  model_tier?: string | null;
}

export interface CandidateInput {
  target_type: string;
  payload: JsonObject;
}

export interface DeliverInput {
  skill_id: string;
  wf_id?: string | null | undefined;
  product_space_id?: string | null | undefined;
  intake_id?: string | null | undefined;
  input?: JsonObject | null | undefined;
  output?: JsonObject | null | undefined;
  candidates: CandidateInput[];
  confidence?: number | null | undefined;
  input_tokens?: number | null | undefined;
  output_tokens?: number | null | undefined;
  source?: 'delivery' | 'llm_auto' | undefined;
  model_id?: string | null | undefined;
  input_cost?: number | null | undefined;
  output_cost?: number | null | undefined;
  currency_code?: string | null | undefined;
}

const TARGET_TYPES = new Set([
  'pwc_combo', 'field_plan', 'c1_recognition', 'atom_batch', 'c7_layer4', 'package_draft',
]);
const REVIEW_TARGET_TYPES = new Set([
  'pwc_combo', 'field_plan', 'c1_recognition', 'atom_batch', 'c7_layer4', 'package_draft',
]);

function runtimeDir(): string {
  return (process.env.LOOM_RUNTIME_DIR ?? '').trim() || fileURLToPath(new URL('../../../runtime', import.meta.url));
}

export function loadRegistry(): { skills: Map<string, SkillDef>; workflows: Map<string, Workflow> } {
  const root = runtimeDir();
  const skills = new Map<string, SkillDef>();
  const workflows = new Map<string, Workflow>();
  try {
    const skillRoot = join(root, 'skills');
    for (const dir of readdirSync(skillRoot)) {
      const file = join(skillRoot, dir, 'skill.yaml');
      try {
        const data = parseYaml(readFileSync(file, 'utf8')) as SkillDef;
        if (data && typeof data.skill_id === 'string') skills.set(data.skill_id, data);
      } catch {
        // skip unreadable entry
      }
    }
    const wfRoot = join(root, 'workflows');
    for (const file of readdirSync(wfRoot)) {
      if (!file.endsWith('.yaml')) continue;
      const data = parseYaml(readFileSync(join(wfRoot, file), 'utf8')) as Workflow;
      if (data && typeof data.wf_id === 'string') workflows.set(data.wf_id, data);
    }
  } catch {
    // empty registry
  }
  return { skills, workflows };
}

function workflowOfSkill(workflows: Map<string, Workflow>, skillId: string): string | null {
  for (const [wfId, wf] of workflows) {
    if ((wf.skills ?? []).some((step) => step.skill_id === skillId)) return wfId;
  }
  return null;
}

export function reviewRole(workflows: Map<string, Workflow>, wfId: string): string {
  const wf = workflows.get(wfId);
  if (!wf) throw new AppError(422, `unregistered skill/workflow: ${JSON.stringify(wfId)}`);
  for (const gate of wf.gates ?? []) {
    if (gate.channel === 'skill7' && typeof gate.role === 'string') return gate.role;
  }
  throw new AppError(422, `unregistered skill/workflow: workflow ${wfId} has no skill7 gate slot`);
}

function producerStep(workflows: Map<string, Workflow>, wfId: string, skillId: string): WorkflowStep | null {
  const wf = workflows.get(wfId);
  if (!wf) throw new AppError(422, `unregistered skill/workflow: ${JSON.stringify(wfId)}`);
  const step = (wf.skills ?? []).find((item) => item.skill_id === skillId);
  if (!step || !step.produces_candidates) return null;
  return step;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNumberInRange(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function validatePayload(targetType: string, payload: JsonObject): void {
  if (targetType === 'pwc_combo') {
    const combos = payload.combos;
    if (!Array.isArray(combos) || combos.length === 0) {
      throw new AppError(422, 'payload.combos must be a non-empty list');
    }
    for (const combo of combos) {
      if (!isObject(combo)) throw new AppError(422, 'payload.combos items must be objects');
      if (!Array.isArray(combo.atom_ids) || combo.atom_ids.length < 2
        || !combo.atom_ids.every((id) => typeof id === 'string')) {
        throw new AppError(422, 'combos.atom_ids must be a list of at least 2 strings');
      }
      if (combo.goals !== undefined && (!Array.isArray(combo.goals) || !combo.goals.every((g) => typeof g === 'string'))) {
        throw new AppError(422, 'combos.goals must be a list of strings');
      }
      for (const field of ['weight', 'logic_score', 'fit_score']) {
        if (combo[field] !== undefined && combo[field] !== null && !isNumberInRange(combo[field], 0, 1)) {
          throw new AppError(422, `combos.${field} must be between 0 and 1`);
        }
      }
      for (const field of ['strategy_refs', 'structure_refs', 'expression_refs']) {
        if (combo[field] !== undefined && (!Array.isArray(combo[field]) || !(combo[field] as unknown[]).every((v) => typeof v === 'string'))) {
          throw new AppError(422, `combos.${field} must be a list of strings`);
        }
      }
    }
    return;
  }
  if (targetType === 'field_plan') {
    if (!Array.isArray(payload.dimensions) || payload.dimensions.length === 0) {
      throw new AppError(422, 'dimensions must be a non-empty list');
    }
    for (const dim of payload.dimensions) {
      if (!isObject(dim)) throw new AppError(422, 'dimensions items must be objects');
      for (const field of ['field_name', 'role', 'source_route']) {
        if (typeof dim[field] !== 'string' || (field === 'field_name' && !(dim[field] as string).length)) {
          throw new AppError(422, `dimensions.${field} is required`);
        }
      }
      if (!isNumberInRange(dim.confidence, 0, 1)) throw new AppError(422, 'dimensions.confidence must be between 0 and 1');
      for (const field of ['similarity']) {
        if (dim[field] !== undefined && dim[field] !== null && !isNumberInRange(dim[field], 0, 1)) {
          throw new AppError(422, `dimensions.${field} must be between 0 and 1`);
        }
      }
      for (const field of ['source_ref', 'fid', 'related_fid', 'definition']) {
        if (dim[field] !== undefined && dim[field] !== null && typeof dim[field] !== 'string') {
          throw new AppError(422, `dimensions.${field} must be a string`);
        }
      }
    }
    for (const field of ['target_atom_min', 'target_atom_max']) {
      if (payload[field] !== undefined && (!Number.isInteger(payload[field]) || (payload[field] as number) < 0)) {
        throw new AppError(422, `${field} must be a non-negative integer`);
      }
    }
    return;
  }
  if (targetType === 'c1_recognition') {
    if (!isObject(payload.signals) || !Object.values(payload.signals).every((v) => isNumberInRange(v, 0, 1))) {
      throw new AppError(422, 'signals must be a dict of 0..1 numbers');
    }
    if (payload.candidates !== undefined) {
      if (!Array.isArray(payload.candidates)) throw new AppError(422, 'candidates must be a list');
      for (const candidate of payload.candidates) {
        if (!isObject(candidate) || typeof candidate.category_id !== 'string' || !isNumberInRange(candidate.conf, 0, 1)) {
          throw new AppError(422, 'candidates must contain category_id and 0..1 conf');
        }
      }
    }
    for (const field of ['industry', 'category_pending_id']) {
      if (payload[field] !== undefined && payload[field] !== null && typeof payload[field] !== 'string') {
        throw new AppError(422, `${field} must be a string`);
      }
    }
    return;
  }
  if (targetType === 'atom_batch') {
    if (!Array.isArray(payload.items) || payload.items.length === 0) {
      throw new AppError(422, 'items must be a non-empty list');
    }
    for (const item of payload.items) {
      if (!isObject(item)) throw new AppError(422, 'items must be objects');
      if (typeof item.content !== 'string' || !item.content.length || typeof item.dimension_id !== 'string') {
        throw new AppError(422, 'items require content and dimension_id');
      }
      if (item.ai_risk !== undefined && !['low', 'medium', 'high', 'critical'].includes(String(item.ai_risk))) {
        throw new AppError(422, 'items.ai_risk is invalid');
      }
      if (item.affinity !== undefined && item.affinity !== null && !isNumberInRange(item.affinity, 0, 1)) {
        throw new AppError(422, 'items.affinity must be between 0 and 1');
      }
      if (item.fact_type !== undefined && item.fact_type !== null
        && !['capacity', 'ingredient', 'concentration', 'wart_type', 'brand'].includes(String(item.fact_type))) {
        throw new AppError(422, 'items.fact_type is invalid');
      }
    }
    return;
  }
  if (targetType === 'c7_layer4') {
    if (typeof payload.category_id !== 'string' || !payload.category_id.length) {
      throw new AppError(422, 'category_id is required');
    }
    if (payload.required_fids !== undefined
      && (!Array.isArray(payload.required_fids) || !payload.required_fids.every((v) => typeof v === 'string'))) {
      throw new AppError(422, 'required_fids must be a list of strings');
    }
    if (payload.l4_proposals !== undefined
      && (!Array.isArray(payload.l4_proposals) || !payload.l4_proposals.every((v) => isObject(v)))) {
      throw new AppError(422, 'l4_proposals must be a list of objects');
    }
    return;
  }
  if (targetType === 'package_draft') {
    if (!isObject(payload) || Object.keys(payload).length === 0) {
      throw new AppError(422, 'package_draft payload must be a non-empty dict');
    }
    if (!['goals', 'structures', 'tone', 'style', 'goal'].some((key) => key in payload)) {
      throw new AppError(422, 'package_draft payload must carry goals/structures/tone/style/goal');
    }
    return;
  }
  throw new AppError(422, `unsupported target_type: ${targetType}`);
}

function validateDelivery(wfId: string, skillId: string, workflows: Map<string, Workflow>, candidates: CandidateInput[]): string {
  const step = producerStep(workflows, wfId, skillId);
  if (!step) throw new AppError(422, `skill ${skillId} is not declared as a candidate producer in ${wfId}`);
  const expected = step.candidate_target ?? '';
  if (!candidates.length) throw new AppError(422, 'candidates must be a non-empty list');
  if (step.single_candidate && candidates.length !== 1) {
    throw new AppError(422, `${expected} delivery must contain exactly one whole-result candidate`);
  }
  for (const candidate of candidates) {
    if (!TARGET_TYPES.has(candidate.target_type)) {
      throw new AppError(422, `unsupported target_type: ${candidate.target_type}`);
    }
    if (candidate.target_type !== expected) {
      throw new AppError(422, `candidate target_type '${candidate.target_type}' does not match declared candidate_target '${expected}' of ${wfId}/${skillId}`);
    }
    validatePayload(candidate.target_type, candidate.payload);
  }
  return expected;
}

async function slaHours(client: PoolClient, targetType: string): Promise<number> {
  const key = `review.sla_hours.${targetType}`;
  const result = await client.query<{ value: unknown }>('SELECT value FROM config_items WHERE key = $1', [key]);
  if (!result.rows[0]) return 72;
  const hours = Number(result.rows[0].value);
  return Number.isFinite(hours) ? hours : 72;
}

function runView(row: Record<string, unknown>) {
  return {
    run_id: row.run_id,
    skill_id: row.skill_id,
    wf_id: row.wf_id,
    tenant_id: row.tenant_id,
    product_space_id: row.product_space_id,
    intake_id: row.intake_id,
    status: row.status,
    source: row.source,
    input: row.input,
    output: row.output,
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
    model_id: row.model_id,
    confidence: row.confidence,
    error: row.error,
    created_by: row.created_by,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

export async function deliverSkillRun(
  pool: Pool,
  input: DeliverInput,
  actor: Actor,
  via: CredentialVia,
) {
  if (!actor.roles.includes('operations')) {
    throw new AppError(403, 'requires one of roles: operations');
  }
  const registry = loadRegistry();
  const skill = registry.skills.get(input.skill_id);
  if (!skill) {
    throw new AppError(422, `unregistered skill/workflow: ${JSON.stringify(input.skill_id)}`);
  }
  const wfId = input.wf_id ?? workflowOfSkill(registry.workflows, input.skill_id);
  if (!wfId) {
    throw new AppError(422, `unregistered skill/workflow: skill ${input.skill_id} is not bound to workflow ${JSON.stringify(wfId)}`);
  }
  const wf = registry.workflows.get(wfId);
  if (!wf || !(wf.skills ?? []).some((step) => step.skill_id === input.skill_id)) {
    throw new AppError(422, `unregistered skill/workflow: skill ${input.skill_id} is not bound to workflow '${wfId}'`);
  }
  const expectedTarget = validateDelivery(wfId, input.skill_id, registry.workflows, input.candidates);
  const intakeAnchor = expectedTarget === 'c1_recognition' || expectedTarget === 'c7_layer4';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let tenantId: string;
    let productSpaceId: string | null = null;
    let intakeId: string | null = null;
    if (intakeAnchor) {
      if (input.intake_id == null || input.product_space_id != null) {
        throw new AppError(422, `${expectedTarget} delivery must use intake_id anchor`);
      }
      const intakeResult = await client.query<{ intake_id: string; tenant_id: string }>(
        'SELECT intake_id, tenant_id FROM product_intake_applications WHERE intake_id = $1',
        [input.intake_id],
      );
      const intake = intakeResult.rows[0];
      if (!intake) throw new AppError(404, 'intake not found');
      tenantId = intake.tenant_id;
      intakeId = intake.intake_id;
    } else {
      if (input.product_space_id == null || input.intake_id != null) {
        throw new AppError(422, `${expectedTarget} delivery must use product_space_id anchor`);
      }
      const psResult = await client.query<{ product_space_id: string; tenant_id: string }>(
        'SELECT product_space_id, tenant_id FROM product_spaces WHERE product_space_id = $1',
        [input.product_space_id],
      );
      const ps = psResult.rows[0];
      if (!ps) throw new AppError(404, 'product space not found');
      tenantId = ps.tenant_id;
      productSpaceId = ps.product_space_id;
    }

    const runId = randomUUID();
    const runResult = await client.query<Record<string, unknown>>(
      `INSERT INTO skill_runs
         (run_id, skill_id, wf_id, tenant_id, product_space_id, intake_id, status, source,
          input, output, input_tokens, output_tokens, model_id, input_cost, output_cost,
          currency_code, confidence, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'succeeded', $13,
               $7::jsonb, $8::jsonb, $9, $10, $14, $15, $16, $17, $11, $12)
       RETURNING run_id, skill_id, wf_id, tenant_id, product_space_id, intake_id,
                 status, source, input, output, input_tokens, output_tokens, model_id,
                 confidence, error, created_by, created_at`,
      [
        runId, input.skill_id, wfId, tenantId, productSpaceId, intakeId,
        input.input == null ? null : JSON.stringify(input.input),
        input.output == null ? null : JSON.stringify(input.output),
        input.input_tokens ?? null, input.output_tokens ?? null,
        input.confidence ?? null, actor.id,
        input.source ?? 'delivery',
        input.model_id ?? null,
        input.input_cost ?? null, input.output_cost ?? null, input.currency_code ?? null,
      ],
    );

    const candidateIds: string[] = [];
    for (let index = 0; index < input.candidates.length; index += 1) {
      const candidate = input.candidates[index]!;
      const candidateId = randomUUID();
      candidateIds.push(candidateId);
      await client.query(
        `INSERT INTO skill_candidates
           (candidate_id, run_id, candidate_index, skill_id, wf_id, tenant_id,
            product_space_id, intake_id, target_type, payload, state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, 'pending_review')`,
        [
          candidateId, runId, index, input.skill_id, wfId, tenantId,
          productSpaceId, intakeId, candidate.target_type, JSON.stringify(candidate.payload),
        ],
      );
      if (REVIEW_TARGET_TYPES.has(candidate.target_type)) {
        const hours = await slaHours(client, candidate.target_type);
        await client.query(
          `INSERT INTO ops_todos
             (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
              assignee_role, detail, due_at)
           VALUES ($1, $2, $3, 'skill_candidate', $4, 'open', $5, $6::jsonb, now() + ($7::text || ' hours')::interval)`,
          [
            randomUUID(), tenantId, `review_${candidate.target_type}`, candidateId,
            reviewRole(registry.workflows, wfId),
            JSON.stringify({ wf_id: wfId, target_type: candidate.target_type, run_id: runId, candidate_index: index }),
            String(hours),
          ],
        );
      }
    }
    await appendAudit(client, {
      tenantId,
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'skill7.run_delivered',
      entityType: 'skill_run',
      entityId: runId,
      detail: {
        skill_id: input.skill_id,
        wf_id: wfId,
        candidates: input.candidates.length,
        model_tier: skill.model_tier ?? null,
        model_id: input.model_id ?? null,
        source: input.source ?? 'delivery',
        anchor: intakeAnchor ? 'intake' : 'product_space',
      },
    });
    await client.query('COMMIT');
    return { run: runView(runResult.rows[0]!), candidate_ids: candidateIds };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
