import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface SceneRouteView {
  scene: string;
  model_id: string;
}

function assertRouteWriter(actor: Actor): void {
  if (!actor.roles.includes('operations') && !actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires one of roles: operations, platform_admin');
  }
}

export async function listSceneRoutes(pool: Pool): Promise<SceneRouteView[]> {
  const result = await pool.query<SceneRouteView>(
    `SELECT scene, model_id FROM ai_scene_routes ORDER BY scene`,
  );
  return result.rows.map((row) => ({ scene: row.scene, model_id: row.model_id }));
}

export async function upsertSceneRoute(
  pool: Pool,
  scene: string,
  modelId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<SceneRouteView> {
  assertRouteWriter(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const model = await client.query<{ model_id: string }>(
      `SELECT model_id FROM ai_models WHERE model_id = $1`,
      [modelId],
    );
    if (model.rows.length === 0) {
      throw new AppError(422, 'routed model does not exist');
    }
    const result = await client.query<SceneRouteView>(
      `INSERT INTO ai_scene_routes (scene, model_id, updated_by, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (scene) DO UPDATE
          SET model_id = EXCLUDED.model_id,
              updated_by = EXCLUDED.updated_by,
              updated_at = now()
       RETURNING scene, model_id`,
      [scene, modelId, actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'ai_scene_route.update',
      entityType: 'ai_scene_route',
      entityId: scene,
      detail: { model_id: modelId },
      via,
    });
    await client.query('COMMIT');
    return { scene: result.rows[0]!.scene, model_id: result.rows[0]!.model_id };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
