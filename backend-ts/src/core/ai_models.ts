import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';
import { createFernetCipher } from './model_registry/crypto.js';
import { hubStatus, isHubConfigured, loadProjection, syncHubProjection } from './model_registry/hub.js';

export interface AiModelView {
  model_id: string;
  model_code: string;
  provider: string;
  capability: string;
  input_price_per_1m: number;
  output_price_per_1m: number;
  currency_code: string | null;
  daily_budget: number | null;
  status: string;
  fallback_model_id: string | null;
  has_active_key: boolean;
}

interface AiModelRow {
  model_id: string; model_code: string; provider: string; capability: string;
  input_price_per_1m: string | number; output_price_per_1m: string | number;
  currency_code: string | null; daily_budget: string | number | null;
  status: string; fallback_model_id: string | null; created_at: Date;
}

interface AiModelKeyRow {
  key_id: string; model_id: string; ciphertext: Buffer; fingerprint: string;
  status: string; created_at: Date; revoked_by: string | null; revoked_at: Date | null;
}

function requirePlatformAdmin(actor: Actor): void {
  if (!actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires one of roles: platform_admin');
  }
}

function hubReadOnly(): AppError {
  return new AppError(410, 'built-in models are managed by model-hub; edit them in the hub');
}

const MODEL_COLUMNS = `model_id, model_code, provider, capability, input_price_per_1m,
  output_price_per_1m, currency_code, daily_budget, status, fallback_model_id, created_at`;

function modelView(row: AiModelRow, hasActiveKey: boolean): AiModelView {
  return {
    model_id: row.model_id,
    model_code: row.model_code,
    provider: row.provider,
    capability: row.capability,
    input_price_per_1m: Number(row.input_price_per_1m),
    output_price_per_1m: Number(row.output_price_per_1m),
    currency_code: row.currency_code,
    daily_budget: row.daily_budget === null ? null : Number(row.daily_budget),
    status: row.status,
    fallback_model_id: row.fallback_model_id,
    has_active_key: hasActiveKey,
  };
}

function capabilityFromModalities(modalities: string[]): string {
  if (modalities.includes('video')) return 'video';
  if (modalities.includes('embedding') && !modalities.includes('text')) return 'embedding';
  return 'chat';
}

function hubModelViews(): AiModelView[] {
  const current = loadProjection();
  if (!current) return [];
  return current.models.map((record) => {
    const pricing = record.pricing ?? {};
    return {
      model_id: record.assignment_id,
      model_code: record.model,
      provider: record.provider,
      capability: capabilityFromModalities(record.modalities),
      input_price_per_1m: Number(pricing.input_usd_per_million ?? 0) || 0,
      output_price_per_1m: Number(pricing.output_usd_per_million ?? 0) || 0,
      currency_code: null,
      daily_budget: null,
      status: 'active',
      fallback_model_id: null,
      has_active_key: Boolean(record.api_key_enc),
    };
  });
}

export async function listAiModels(pool: Pool): Promise<AiModelView[]> {
  if (isHubConfigured()) {
    const current = loadProjection();
    if (current) return hubModelViews();
  }
  const rows = await pool.query<AiModelRow & { has_active_key: boolean }>(
    `SELECT m.model_id, m.model_code, m.provider, m.capability, m.input_price_per_1m,
            m.output_price_per_1m, m.currency_code, m.daily_budget, m.status,
            m.fallback_model_id, m.created_at,
            EXISTS (SELECT 1 FROM ai_model_keys k
                     WHERE k.model_id = m.model_id AND k.status = 'active') AS has_active_key
       FROM ai_models m ORDER BY m.model_code`,
  );
  return rows.rows.map((row) => modelView(row, Boolean(row.has_active_key)));
}

export function aiModelsHubStatus() {
  return hubStatus();
}

export async function syncAiModelsHub() {
  if (!isHubConfigured()) throw new AppError(409, 'model-hub is not configured');
  try {
    const result = await syncHubProjection();
    if (result === null) throw new AppError(409, 'model-hub is not configured');
    return result;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'hub sync failed');
  }
}

export interface AiModelCreateInput {
  model_code: string; provider: string; capability?: 'chat' | 'embedding' | 'video' | undefined;
  input_price_per_1m?: number | undefined; output_price_per_1m?: number | undefined;
  currency_code?: string | null | undefined; daily_budget?: number | null | undefined;
  fallback_model_id?: string | null | undefined;
}

export async function createAiModel(
  pool: Pool, input: AiModelCreateInput, actor: Actor,
): Promise<AiModelView> {
  if (isHubConfigured()) throw hubReadOnly();
  requirePlatformAdmin(actor);
  if (input.fallback_model_id !== undefined && input.fallback_model_id !== null) {
    throw new AppError(422, 'fallback_model_id cannot be set at creation');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const exists = await client.query('SELECT 1 FROM ai_models WHERE model_code = $1', [input.model_code]);
    if (exists.rows[0]) {
      throw new AppError(422, `model_code '${input.model_code}' already exists`);
    }
    const inserted = await client.query<AiModelRow>(
      `INSERT INTO ai_models
         (model_id, model_code, provider, capability, input_price_per_1m, output_price_per_1m,
          currency_code, daily_budget, status, fallback_model_id, created_by, updated_by)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'active', NULL, $8, $8)
       RETURNING ${MODEL_COLUMNS}`,
      [
        input.model_code, input.provider, input.capability ?? 'chat',
        input.input_price_per_1m ?? 0, input.output_price_per_1m ?? 0,
        input.currency_code ?? null, input.daily_budget ?? null, actor.id,
      ],
    );
    const row = inserted.rows[0]!;
    await appendAudit(client, {
      tenantId: '_platform', actorId: actor.id, actorRoles: actor.roles,
      action: 'ai_model.create', entityType: 'ai_model', entityId: row.model_id,
      detail: { model_code: row.model_code, provider: row.provider }, via: 'declared',
    });
    await client.query('COMMIT');
    return modelView(row, false);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface AiModelPatchInput {
  input_price_per_1m?: number | null | undefined;
  output_price_per_1m?: number | null | undefined;
  currency_code?: string | null | undefined;
  daily_budget?: number | null | undefined;
  status?: string | null | undefined;
  capability?: 'chat' | 'embedding' | 'video' | null | undefined;
  fallback_model_id?: string | null | undefined;
}

export async function patchAiModel(
  pool: Pool, modelId: string, input: AiModelPatchInput, actor: Actor,
): Promise<AiModelView> {
  if (isHubConfigured()) throw hubReadOnly();
  requirePlatformAdmin(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<AiModelRow>(
      `SELECT ${MODEL_COLUMNS} FROM ai_models WHERE model_id = $1`, [modelId],
    );
    const row = existing.rows[0];
    if (!row) throw new AppError(404, `model ${modelId} not found`);
    if (input.fallback_model_id !== undefined && input.fallback_model_id !== null) {
      if (input.fallback_model_id === modelId) {
        throw new AppError(422, 'fallback_model_id cannot point to the model itself');
      }
      const target = await client.query('SELECT 1 FROM ai_models WHERE model_id = $1', [input.fallback_model_id]);
      if (!target.rows[0]) throw new AppError(422, 'fallback model does not exist');
    }
    const changes: Record<string, unknown> = {};
    for (const key of [
      'input_price_per_1m', 'output_price_per_1m', 'currency_code',
      'daily_budget', 'status', 'capability', 'fallback_model_id',
    ] as const) {
      const value = input[key];
      if (value !== undefined) changes[key] = value;
    }
    const keys = Object.keys(changes);
    if (keys.length > 0) {
      const sets = keys.map((key, i) => `${key} = $${i + 3}`);
      await client.query(
        `UPDATE ai_models SET ${sets.join(', ')}, updated_by = $2, updated_at = now()
          WHERE model_id = $1`,
        [modelId, actor.id, ...keys.map((key) => changes[key])],
      );
    } else {
      await client.query('UPDATE ai_models SET updated_by = $2, updated_at = now() WHERE model_id = $1', [modelId, actor.id]);
    }
    await appendAudit(client, {
      tenantId: '_platform', actorId: actor.id, actorRoles: actor.roles,
      action: 'ai_model.update', entityType: 'ai_model', entityId: modelId,
      detail: changes, via: 'declared',
    });
    const updated = await client.query<AiModelRow>(
      `SELECT ${MODEL_COLUMNS} FROM ai_models WHERE model_id = $1`, [modelId],
    );
    const active = await client.query(
      `SELECT 1 FROM ai_model_keys WHERE model_id = $1 AND status = 'active' LIMIT 1`, [modelId],
    );
    await client.query('COMMIT');
    return modelView(updated.rows[0]!, Boolean(active.rows[0]));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function keyView(row: AiModelKeyRow) {
  return { key_id: row.key_id, model_id: row.model_id, fingerprint: row.fingerprint, status: row.status };
}

export async function listAiModelKeys(pool: Pool, modelId: string) {
  const rows = await pool.query<AiModelKeyRow>(
    `SELECT key_id, model_id, ciphertext, fingerprint, status, created_at, revoked_by, revoked_at
       FROM ai_model_keys WHERE model_id = $1 ORDER BY created_at DESC`,
    [modelId],
  );
  return rows.rows.map(keyView);
}

export async function createAiModelKey(
  pool: Pool, modelId: string, secret: string, actor: Actor,
) {
  if (isHubConfigured()) throw hubReadOnly();
  requirePlatformAdmin(actor);
  const masterKey = (process.env.LOOM_MASTER_KEY ?? '').trim() || undefined;
  const cipher = createFernetCipher(masterKey);
  const encrypted = Buffer.from(cipher.encrypt(secret), 'utf8');
  const fingerprint = cipher.fingerprint(secret);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const model = await client.query('SELECT 1 FROM ai_models WHERE model_id = $1', [modelId]);
    if (!model.rows[0]) throw new AppError(404, `model ${modelId} not found`);
    const old = await client.query<{ key_id: string }>(
      `SELECT key_id FROM ai_model_keys WHERE model_id = $1 AND status = 'active' ORDER BY created_at DESC`,
      [modelId],
    );
    await client.query(
      `UPDATE ai_model_keys SET status = 'revoked', revoked_by = $2, revoked_at = now()
        WHERE model_id = $1 AND status = 'active'`,
      [modelId, actor.id],
    );
    const inserted = await client.query<AiModelKeyRow>(
      `INSERT INTO ai_model_keys
         (key_id, model_id, ciphertext, fingerprint, status, created_by, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'active', $4, now())
       RETURNING key_id, model_id, ciphertext, fingerprint, status, created_at, revoked_by, revoked_at`,
      [modelId, encrypted, fingerprint, actor.id],
    );
    const key = inserted.rows[0]!;
    await appendAudit(client, {
      tenantId: '_platform', actorId: actor.id, actorRoles: actor.roles,
      action: 'ai_model_key.rotate', entityType: 'ai_model_key', entityId: key.key_id,
      detail: { model_id: modelId, fingerprint, revoked: old.rows.length }, via: 'declared',
    });
    await client.query('COMMIT');
    return keyView(key);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeAiModelKey(pool: Pool, keyId: string, actor: Actor) {
  if (isHubConfigured()) throw hubReadOnly();
  requirePlatformAdmin(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<AiModelKeyRow>(
      `SELECT key_id, model_id, ciphertext, fingerprint, status, created_at, revoked_by, revoked_at
         FROM ai_model_keys WHERE key_id = $1`, [keyId],
    );
    const key = existing.rows[0];
    if (!key) throw new AppError(404, `key ${keyId} not found`);
    if (key.status === 'active') {
      await client.query(
        `UPDATE ai_model_keys SET status = 'revoked', revoked_by = $2, revoked_at = now()
          WHERE key_id = $1`,
        [keyId, actor.id],
      );
    }
    await appendAudit(client, {
      tenantId: '_platform', actorId: actor.id, actorRoles: actor.roles,
      action: 'ai_model_key.revoke', entityType: 'ai_model_key', entityId: keyId,
      detail: { model_id: key.model_id }, via: 'declared',
    });
    const updated = await client.query<AiModelKeyRow>(
      `SELECT key_id, model_id, ciphertext, fingerprint, status, created_at, revoked_by, revoked_at
         FROM ai_model_keys WHERE key_id = $1`, [keyId],
    );
    await client.query('COMMIT');
    return keyView(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
