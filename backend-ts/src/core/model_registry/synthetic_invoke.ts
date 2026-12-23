import { createHash, randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { AppError } from '../../errors.js';

type Queryable = Pick<Pool | PoolClient, 'query'>;

interface ModelRow {
  model_id: string; model_code: string; provider: string; capability: string;
  status: string; fallback_model_id: string | null;
}

function buildOutput(scene: string, variables: Record<string, unknown>): Record<string, unknown> {
  if (scene === 'ATOM-EVIDENCE') {
    const content = String(variables.content ?? '');
    return { evidence: `AI 补证（synthetic）：${content} 系产品既有表达，可用于复核。` };
  }
  if (scene === 'ARTICLE-GEN') {
    const finalId = String(variables._final_id ?? '');
    const goal = String(variables._goal ?? '');
    const language = String(variables.language || 'zh-CN');
    if (language !== 'zh-CN') {
      return {
        body: `synthetic article title (${goal || 'unspecified'})\nsynthetic ARTICLE-GEN placeholder body (final_id=${finalId}, goal=${goal}, language=${language})`,
      };
    }
    return {
      body: `synthetic 内容标题（${goal || '未指定目的'}）\nsynthetic ARTICLE-GEN 占位正文（final_id=${finalId}，goal=${goal}）`,
    };
  }
  if (scene === 'VIDEO-GEN') {
    const finalId = String(variables._final_id ?? '');
    const language = String(variables.language || 'zh-CN');
    return { video_ref: finalId ? `synthetic:video:${finalId}:${language}` : '' };
  }
  if (scene === 'ARTICLE-QC') {
    const body = String(variables.body ?? '');
    if (body.includes('[LOW_QC]')) {
      return { score: 0.62, issues: [{ code: 'low_quality', message: 'synthetic low-quality marker' }] };
    }
    if (!body.trim()) {
      return { score: 0.55, issues: [{ code: 'empty_body', message: 'body is empty' }] };
    }
    return { score: 0.92, issues: [] };
  }
  if (scene === 'ARTICLE-SEMANTIC-CHECK') {
    const body = String(variables.body ?? '');
    if (body.includes('[SEMANTIC_RISK]')) {
      return {
        findings: [{
          code: 'unsubstantiated_claim',
          message: 'synthetic semantic risk marker',
          excerpt: '[SEMANTIC_RISK]',
        }],
      };
    }
    return { findings: [] };
  }
  if (scene === 'DIM-MERGE') {
    const routes = Array.isArray(variables._routes) ? variables._routes as Array<{ route: string }> : [];
    const firstRoute = routes[0]?.route ?? 'user_input';
    const riskRoute = routes.find((r) => r.route.includes('risk'))?.route ?? firstRoute;
    const dimMin = Number(variables._dim_min ?? 3);
    const dimMax = Number(variables._dim_max ?? 8);
    const sensitive = Boolean(variables._sensitive);
    const activeFields = Array.isArray(variables._active_fields)
      ? variables._active_fields as Array<{ fid: string; field_name: string }> : [];
    const profile = (variables._profile ?? {}) as Record<string, string>;
    const capacity = dimMax - (sensitive ? 1 : 0);
    const dimensions: Array<Record<string, unknown>> = activeFields.slice(0, Math.max(0, capacity)).map((f) => ({
      field_name: f.field_name,
      role: 'product_attribute',
      source_route: firstRoute,
      confidence: 0.9,
      source_ref: `g2:${f.fid}`,
      fid: f.fid,
    }));
    for (const key of Object.keys(profile)) {
      if (dimensions.length >= Math.min(dimMin, capacity)) break;
      dimensions.push({
        field_name: String(key),
        role: 'product_attribute',
        source_route: firstRoute,
        confidence: 0.9,
        source_ref: `product_profile:${key}`,
        definition: 'synthetic DIM-MERGE 资料键结构提案',
      });
    }
    let n = 1;
    const activeFids = activeFields.map((f) => f.fid);
    const fallbackRef = Object.keys(profile).length
      ? `product_profile:${Object.keys(profile)[0]}`
      : activeFids.length ? `g2:${activeFids[0]}` : null;
    while (capacity >= 1 && dimensions.length < Math.min(dimMin, capacity) && fallbackRef) {
      dimensions.push({
        field_name: `待补维度·${n}`,
        role: 'product_attribute',
        source_route: firstRoute,
        confidence: 0.9,
        source_ref: fallbackRef,
        definition: 'synthetic DIM-MERGE 占位结构提案',
      });
      n += 1;
    }
    if (sensitive && dimensions.length < dimMax) {
      const tag = String(variables._industry_tag || 'sensitive');
      dimensions.push({
        field_name: '合规风险控制',
        role: 'risk_control',
        source_route: riskRoute,
        confidence: 0.9,
        source_ref: `industry_tag:${tag}`,
        definition: 'synthetic DIM-MERGE 敏感行业风控结构提案',
      });
    }
    return {
      target_atom_min: variables._target_atom_min,
      target_atom_max: variables._target_atom_max,
      dimensions,
    };
  }
  if (scene === 'CONFLICT-PRECHECK') {
    const batchSize = Number(variables._batch_size ?? 1);
    const dims = Array.isArray(variables._selected_dims)
      ? variables._selected_dims as Array<{ dimension_id: string; field_name?: string }> : [];
    const items: Array<Record<string, unknown>> = [];
    const shared = 'synthetic conflict precheck 这是用于字段原子池扩充的合成冲突预检确定性结构候选条目内容';
    for (const dim of dims) {
      if (items.length >= batchSize) break;
      const base = shared + String(dim.field_name || dim.dimension_id);
      items.push({ content: `${base}甲`, dimension_id: dim.dimension_id, ai_risk: 'low' });
      if (items.length < batchSize) items.push({ content: `${base}乙`, dimension_id: dim.dimension_id, ai_risk: 'low' });
    }
    return { batch_size: batchSize, items };
  }
  if (scene === 'CAT-RECOG') {
    const profile = (variables._profile ?? {}) as Record<string, unknown>;
    const scoreOf = (text: string) => {
      let score = 0.75;
      if (text.length >= 10) score += 0.20;
      if (text.length >= 20) score += 0.04;
      return Math.round(Math.min(score, 0.99) * 10000) / 10000;
    };
    const signalKeys = Array.isArray(variables._signal_keys) ? variables._signal_keys as string[] : [];
    const signals: Record<string, number> = {};
    for (const key of signalKeys) signals[key] = scoreOf(String(profile[key] ?? ''));
    const options = Array.isArray(variables._category_options)
      ? variables._category_options as Array<{ category_id: string }> : [];
    const confidences = [0.95, 0.80];
    const candidates = options.slice(0, 2).map((opt, index) => ({
      category_id: opt.category_id, conf: confidences[index],
    }));
    return { signals, candidates };
  }
  if (scene === 'TYPE-MATCH') {
    const required = Array.isArray(variables._required_fids) ? variables._required_fids as string[] : [];
    const active = new Set(Array.isArray(variables._active_fids) ? variables._active_fids as string[] : []);
    return {
      category_id: variables._category_id,
      required_fids: required,
      l4_proposals: required.filter((fid) => !active.has(fid)).map((fid) => ({
        field_name: `待补字段·${fid}`,
        definition: 'synthetic TYPE-MATCH 覆盖率缺口结构提案',
      })),
    };
  }
  if (scene === 'PWC-BUILDER') {
    const atoms = Array.isArray(variables._approved_atoms)
      ? variables._approved_atoms as Array<{ atom_id: string; dimension_id?: string | null }> : [];
    const byDim: Record<string, string[]> = {};
    for (const atom of atoms) {
      if (!atom.dimension_id) continue;
      (byDim[atom.dimension_id] ??= []).push(atom.atom_id);
    }
    const dims = Object.keys(byDim).sort();
    const combos: Array<{ atom_ids: string[]; goals: string[] }> = [];
    if (dims.length >= 2) {
      const anchor = byDim[dims[0]!]![0]!;
      for (const dim of dims.slice(1, 6)) {
        combos.push({ atom_ids: [anchor, byDim[dim]![0]!], goals: [] });
      }
    }
    return { combos };
  }
  return { error: 'unsupported_scene' };
}

export async function invokeSyntheticScene(
  db: Queryable,
  scene: string,
  variables: Record<string, unknown>,
): Promise<{ model_id: string; model_code: string; text: string; output: Record<string, unknown> }> {
  const routeResult = await db.query<{ model_id: string }>(
    'SELECT model_id FROM ai_scene_routes WHERE scene = $1', [scene],
  );
  const modelId = routeResult.rows[0]?.model_id;
  if (!modelId) throw new AppError(422, `no model route for scene '${scene}'`);
  const modelResult = await db.query<ModelRow>(
    `SELECT model_id, model_code, provider, capability, status, fallback_model_id
       FROM ai_models WHERE model_id = $1`, [modelId],
  );
  let model = modelResult.rows[0];
  if (!model) throw new AppError(422, `routed model ${modelId} missing`);
  if (model.status !== 'active') {
    if (model.fallback_model_id) {
      const fallback = await db.query<ModelRow>(
        `SELECT model_id, model_code, provider, capability, status, fallback_model_id
           FROM ai_models WHERE model_id = $1`, [model.fallback_model_id],
      );
      if (fallback.rows[0] && fallback.rows[0].status === 'active') model = fallback.rows[0];
      else throw new AppError(409, `model for scene '${scene}' disabled without active fallback`);
    } else {
      throw new AppError(409, `model for scene '${scene}' disabled without active fallback`);
    }
  }
  if (model.capability !== 'chat') {
    throw new AppError(422, `model routed to scene '${scene}' has capability '${model.capability}', expected 'chat'`);
  }
  if (model.provider !== 'synthetic') {
    throw new AppError(422, `scene '${scene}' is routed to provider '${model.provider}'; real LLM invocation is not migrated yet`);
  }
  const output = buildOutput(scene, variables);
  return { model_id: model.model_id, model_code: model.model_code, text: JSON.stringify(output), output };
}

const EMBEDDING_DIM = 1536;

function cjkTokens(text: string): string[] {
  const chars = [...text].filter((ch) => /[\u4e00-\u9fff]/.test(ch));
  const out = [...chars];
  for (let i = 0; i + 1 < chars.length; i += 1) out.push(chars[i]! + chars[i + 1]!);
  return out;
}

export function embedSyntheticTexts(texts: string[]): number[][] {
  return texts.map((text) => {
    const lowered = text.toLowerCase();
    const ascii = lowered.match(/[a-z0-9]+/g) ?? [];
    const tokens = [...ascii, ...cjkTokens(lowered)];
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    const vec = new Array<number>(EMBEDDING_DIM).fill(0);
    for (const [token, count] of counts) {
      const digest = createHash('sha256').update(token, 'utf8').digest();
      const bucket = digest.readUInt32LE(0) % EMBEDDING_DIM;
      const sign = (digest[4]! & 1) ? 1 : -1;
      vec[bucket] = (vec[bucket] ?? 0) + sign * count;
    }
    const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0));
    return norm ? vec.map((v) => v / norm) : vec;
  });
}

export async function invokeSyntheticEmbedding(
  db: Queryable,
  scene: string,
  texts: string[],
): Promise<{ model_id: string; model_code: string; vectors: number[][] }> {
  const routeResult = await db.query<{ model_id: string }>(
    'SELECT model_id FROM ai_scene_routes WHERE scene = $1', [scene],
  );
  const modelId = routeResult.rows[0]?.model_id;
  if (!modelId) throw new AppError(422, `no model route for scene '${scene}'`);
  const modelResult = await db.query<ModelRow>(
    `SELECT model_id, model_code, provider, capability, status, fallback_model_id
       FROM ai_models WHERE model_id = $1`, [modelId],
  );
  let model = modelResult.rows[0];
  if (!model) throw new AppError(422, `routed model ${modelId} missing`);
  if (model.status !== 'active') {
    if (model.fallback_model_id) {
      const fallback = await db.query<ModelRow>(
        `SELECT model_id, model_code, provider, capability, status, fallback_model_id
           FROM ai_models WHERE model_id = $1`, [model.fallback_model_id],
      );
      if (fallback.rows[0] && fallback.rows[0].status === 'active') model = fallback.rows[0];
      else throw new AppError(409, `model for scene '${scene}' disabled without active fallback`);
    } else {
      throw new AppError(409, `model for scene '${scene}' disabled without active fallback`);
    }
  }
  if (model.capability !== 'embedding') {
    throw new AppError(422, `model routed to scene '${scene}' has capability '${model.capability}', expected 'embedding'`);
  }
  if (model.provider !== 'synthetic') {
    throw new AppError(422, `scene '${scene}' is routed to provider '${model.provider}'; real LLM invocation is not migrated yet`);
  }
  return { model_id: model.model_id, model_code: model.model_code, vectors: embedSyntheticTexts(texts) };
}
