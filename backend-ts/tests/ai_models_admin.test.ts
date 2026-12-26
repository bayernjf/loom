import { randomBytes } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('AI model registry and key administration', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const modelCode = `zz-model-${suffix}`;
  const modelCode2 = `zz-fallback-${suffix}`;
  const modelCode3 = `zz-key-${suffix}`;
  const modelIds: string[] = [];
  const keyIds: string[] = [];
  let app: ReturnType<typeof buildApp>;
  const previousMasterKey = process.env.LOOM_MASTER_KEY;

  beforeAll(async () => {
    process.env.LOOM_MASTER_KEY = 'zz-test-master-key';
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (previousMasterKey === undefined) delete process.env.LOOM_MASTER_KEY;
    else process.env.LOOM_MASTER_KEY = previousMasterKey;
    if (keyIds.length) await pool.query('DELETE FROM ai_model_keys WHERE key_id = ANY($1)', [keyIds]);
    if (modelIds.length) {
      await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [modelIds]);
      await pool.query('UPDATE ai_models SET fallback_model_id = NULL WHERE model_id = ANY($1)', [modelIds]);
      await pool.query('DELETE FROM ai_models WHERE model_id = ANY($1)', [modelIds]);
    }
    if (keyIds.length) await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [keyIds]);
    await pool.end();
  });

  it('creates patches lists and validates models', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/admin/ai-models' })).statusCode).toBe(422);
    expect((await app.inject({
      method: 'GET', url: '/api/admin/ai-models?actor_id=ops&roles=operations',
    })).statusCode).toBe(403);

    const forbidden = await app.inject({
      method: 'POST', url: '/api/admin/ai-models',
      payload: { model_code: modelCode, provider: 'openai', actor: { id: 'u', roles: ['operations'] } },
    });
    expect(forbidden.statusCode).toBe(403);

    const badFallback = await app.inject({
      method: 'POST', url: '/api/admin/ai-models',
      payload: {
        model_code: modelCode, provider: 'openai', fallback_model_id: 'nope',
        actor: { id: 'pa', roles: ['platform_admin'] },
      },
    });
    expect(badFallback.statusCode).toBe(422);

    const created = await app.inject({
      method: 'POST', url: '/api/admin/ai-models',
      payload: {
        model_code: modelCode, provider: 'openai', capability: 'chat',
        input_price_per_1m: 1.5, output_price_per_1m: 2.5, currency_code: 'USD',
        daily_budget: 10,
        actor: { id: 'pa', roles: ['platform_admin'] },
      },
    });
    expect(created.statusCode).toBe(201);
    const model = created.json() as Record<string, unknown>;
    modelIds.push(String(model.model_id));
    expect(model).toEqual(expect.objectContaining({
      model_code: modelCode, provider: 'openai', capability: 'chat',
      input_price_per_1m: 1.5, output_price_per_1m: 2.5, currency_code: 'USD',
      daily_budget: 10, status: 'active', fallback_model_id: null, has_active_key: false,
    }));

    const duplicate = await app.inject({
      method: 'POST', url: '/api/admin/ai-models',
      payload: { model_code: modelCode, provider: 'openai', actor: { id: 'pa', roles: ['platform_admin'] } },
    });
    expect(duplicate.statusCode).toBe(422);

    const fallback = await app.inject({
      method: 'POST', url: '/api/admin/ai-models',
      payload: { model_code: modelCode2, provider: 'anthropic', actor: { id: 'pa', roles: ['platform_admin'] } },
    });
    const fallbackModel = fallback.json() as { model_id: string };
    modelIds.push(fallbackModel.model_id);

    const selfFallback = await app.inject({
      method: 'PATCH', url: `/api/admin/ai-models/${String(model.model_id)}`,
      payload: { fallback_model_id: String(model.model_id), actor: { id: 'pa', roles: ['platform_admin'] } },
    });
    expect(selfFallback.statusCode).toBe(422);

    const patched = await app.inject({
      method: 'PATCH', url: `/api/admin/ai-models/${String(model.model_id)}`,
      payload: {
        output_price_per_1m: 3.25, daily_budget: null, capability: 'embedding',
        fallback_model_id: fallbackModel.model_id, status: 'disabled',
        actor: { id: 'pa', roles: ['platform_admin'] },
      },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toEqual(expect.objectContaining({
      output_price_per_1m: 3.25, daily_budget: null, capability: 'embedding',
      fallback_model_id: fallbackModel.model_id, status: 'disabled',
    }));

    const missing = await app.inject({
      method: 'PATCH', url: '/api/admin/ai-models/nope',
      payload: { status: 'active', actor: { id: 'pa', roles: ['platform_admin'] } },
    });
    expect(missing.statusCode).toBe(404);

    const list = await app.inject({
      method: 'GET', url: '/api/admin/ai-models?actor_id=pa&roles=platform_admin',
    });
    expect(list.statusCode).toBe(200);
    expect((list.json() as Array<{ model_id: string }>).some((row) => row.model_id === model.model_id)).toBe(true);
  });

  it('rotates lists and revokes model keys, and reports hub status', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/admin/ai-models',
      payload: { model_code: modelCode3, provider: 'openai', actor: { id: 'pa', roles: ['platform_admin'] } },
    });
    const modelId = (created.json() as { model_id: string }).model_id;
    modelIds.push(modelId);
    const actor = { id: 'pa', roles: ['platform_admin'] };
    const rotate = (secret: string) => app.inject({
      method: 'POST', url: `/api/admin/ai-models/${modelId}/keys`, payload: { secret, actor },
    });
    const first = await rotate('sk-secret-first');
    expect(first.statusCode).toBe(201);
    const firstKey = first.json() as Record<string, unknown>;
    keyIds.push(String(firstKey.key_id));
    expect(firstKey).toEqual({
      key_id: firstKey.key_id, model_id: modelId, fingerprint: 'irst', status: 'active',
    });

    const keyRows = await pool.query<{ ciphertext: Buffer }>(
      'SELECT ciphertext FROM ai_model_keys WHERE key_id = $1', [firstKey.key_id],
    );
    expect(Buffer.from(keyRows.rows[0]!.ciphertext).toString('utf8').startsWith('gAAAA')).toBe(true);

    const second = await rotate('sk-secret-5678');
    const secondKey = second.json() as Record<string, unknown>;
    keyIds.push(String(secondKey.key_id));
    expect(secondKey.fingerprint).toBe('5678');

    const keys = await app.inject({ method: 'GET', url: `/api/admin/ai-models/${modelId}/keys` });
    expect(keys.statusCode).toBe(200);
    const rows = keys.json() as Array<{ key_id: string; status: string }>;
    expect(rows.find((row) => row.key_id === firstKey.key_id)?.status).toBe('revoked');
    expect(rows.find((row) => row.key_id === secondKey.key_id)?.status).toBe('active');

    const models = await app.inject({
      method: 'GET', url: '/api/admin/ai-models?actor_id=pa&roles=platform_admin',
    });
    expect((models.json() as Array<{ model_id: string; has_active_key: boolean }>)
      .find((row) => row.model_id === modelId)?.has_active_key).toBe(true);

    const revoked = await app.inject({
      method: 'POST', url: `/api/admin/ai-model-keys/${String(secondKey.key_id)}/revoke`,
      payload: { actor },
    });
    expect(revoked.statusCode).toBe(200);
    expect((revoked.json() as { status: string }).status).toBe('revoked');

    const missingRevoke = await app.inject({
      method: 'POST', url: '/api/admin/ai-model-keys/nope/revoke', payload: { actor },
    });
    expect(missingRevoke.statusCode).toBe(404);

    const shortSecret = await rotate('short');
    expect(shortSecret.statusCode).toBe(422);

    const hubStatus = await app.inject({
      method: 'GET', url: '/api/admin/ai-models/hub-status?actor_id=pa&roles=platform_admin',
    });
    expect(hubStatus.statusCode).toBe(200);
    expect(hubStatus.json()).toEqual({
      configured: false, disabled: false, revision: null, model_count: 0,
    });
    const hubSync = await app.inject({
      method: 'POST', url: '/api/admin/ai-models/hub-sync?actor_id=pa&roles=platform_admin',
    });
    expect(hubSync.statusCode).toBe(409);
    expect(hubSync.json()).toEqual({ detail: 'model-hub is not configured' });
  });
});
