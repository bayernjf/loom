import type { Pool, PoolClient } from 'pg';

import { AppError } from '../../errors.js';
import { createFernetCipher } from './crypto.js';
import { isHubConfigured, loadProjection } from './hub.js';

type Queryable = Pick<Pool | PoolClient, 'query'>;

interface ModelRow {
  model_id: string;
  model_code: string;
  provider: string;
  capability: string;
  status: string;
  fallback_model_id: string | null;
}

export interface VideoRoute {
  provider: string;
  model_code: string;
  api_key: string;
  base_url: string | null;
  assignment_id: string | null;
}

export const VIDEO_GEN_SCENE = 'VIDEO-GEN';

export async function resolveVideoRoute(db: Queryable): Promise<VideoRoute> {
  if (isHubConfigured()) {
    const projection = loadProjection();
    if (projection) {
      const candidates = projection.models.filter((model) => model.modalities.includes('video'));
      const record = candidates.find((model) => model.is_default) ?? candidates[0];
      if (record && record.api_key_enc) {
        if (record.provider === 'synthetic') {
          throw new AppError(409, `scene '${VIDEO_GEN_SCENE}' is routed to synthetic provider; real video needs a vendor model`);
        }
        const masterKey = (process.env.LOOM_MASTER_KEY ?? '').trim() || undefined;
        try {
          const apiKey = createFernetCipher(masterKey).decrypt(record.api_key_enc);
          return {
            provider: record.provider,
            model_code: record.model,
            api_key: apiKey,
            base_url: record.base_url || null,
            assignment_id: record.assignment_id || null,
          };
        } catch {
          // Hub key decrypt failure falls back to legacy route, mirroring Python resolve_hub_model.
        }
      }
    }
  }
  const routeResult = await db.query<{ model_id: string }>(
    'SELECT model_id FROM ai_scene_routes WHERE scene = $1',
    [VIDEO_GEN_SCENE],
  );
  const route = routeResult.rows[0];
  if (!route) throw new AppError(409, `no model route for scene '${VIDEO_GEN_SCENE}'`);
  const modelResult = await db.query<ModelRow>(
    `SELECT model_id, model_code, provider, capability, status, fallback_model_id
       FROM ai_models WHERE model_id = $1`,
    [route.model_id],
  );
  const model = modelResult.rows[0];
  if (!model) throw new AppError(409, `routed model ${route.model_id} missing`);
  let resolved = model;
  if (model.status !== 'active') {
    if (model.fallback_model_id) {
      const fallbackResult = await db.query<ModelRow>(
        `SELECT model_id, model_code, provider, capability, status, fallback_model_id
           FROM ai_models WHERE model_id = $1`,
        [model.fallback_model_id],
      );
      const fallback = fallbackResult.rows[0];
      if (!fallback || fallback.status !== 'active') {
        throw new AppError(409, `model for scene '${VIDEO_GEN_SCENE}' disabled without active fallback`);
      }
      resolved = fallback;
    } else {
      throw new AppError(409, `model for scene '${VIDEO_GEN_SCENE}' disabled without active fallback`);
    }
  }
  if (resolved.capability !== 'video') {
    throw new AppError(
      409,
      `model routed to scene '${VIDEO_GEN_SCENE}' has capability '${resolved.capability}', expected 'video'`,
    );
  }
  if (resolved.provider === 'synthetic') {
    throw new AppError(409, `scene '${VIDEO_GEN_SCENE}' is routed to synthetic provider; real video needs a vendor model`);
  }
  const keyResult = await db.query<{ ciphertext: string }>(
    `SELECT ciphertext FROM ai_model_keys
      WHERE model_id = $1 AND status = 'active'
      ORDER BY created_at DESC LIMIT 1`,
    [resolved.model_id],
  );
  const key = keyResult.rows[0];
  if (!key) throw new AppError(409, `no active API key for model ${resolved.model_id}`);
  const masterKey = (process.env.LOOM_MASTER_KEY ?? '').trim() || undefined;
  let apiKey: string;
  try {
    apiKey = createFernetCipher(masterKey).decrypt(key.ciphertext);
  } catch {
    throw new AppError(409, `could not decrypt API key for model ${resolved.model_id}`);
  }
  const baseUrl = (process.env[`LOOM_LLM_BASE_URL_${resolved.provider.toUpperCase()}`] ?? '').trim() || null;
  return {
    provider: resolved.provider,
    model_code: resolved.model_code,
    api_key: apiKey,
    base_url: baseUrl,
    assignment_id: null,
  };
}
