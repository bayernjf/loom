import type { Pool, PoolClient } from 'pg';

import { AppError } from '../../errors.js';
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
        return { provider: record.provider, model_code: record.model };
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
  return { provider: resolved.provider, model_code: resolved.model_code };
}
