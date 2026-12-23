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
