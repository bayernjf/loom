import { randomBytes } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { ConfigCache } from '../src/core/config_cache.js';

describe('config center history and rollback routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const key = `test.l1.config.${Date.now()}.${randomBytes(3).toString('hex')}`;
  const cache = new ConfigCache();
  const publisher = { publish: vi.fn().mockResolvedValue(1) };
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO config_items
         (key, category, value, value_type, validation, source_ref, version, updated_by)
       VALUES ($1, 'test', '10'::jsonb, 'int', '{"min":1,"max":100}'::jsonb, 'test', 1, 'tester')`,
      [key],
    );
    await pool.query(
      `INSERT INTO config_item_versions
         (version_id, key, version, value, change_note, changed_by)
       VALUES (gen_random_uuid()::text, $1, 1, '10'::jsonb, 'initial', 'tester')`,
      [key],
    );
    app = buildApp({
      pool,
      staffAuthEnabled: false,
      configCache: cache,
      configPublisher: publisher,
    });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE entity_type = $1 AND entity_id = $2', ['config_item', key]);
    await pool.query('DELETE FROM config_item_versions WHERE key = $1', [key]);
    await pool.query('DELETE FROM config_items WHERE key = $1', [key]);
    await pool.end();
  });

  it('updates, lists history, rolls back with audit and cache/invalidation side effects', async () => {
    const readActor = 'actor_id=tester&roles=platform_admin';
    const update = await app.inject({
      method: 'PUT',
      url: `/api/admin/config/${key}`,
      payload: { value: 20, change_note: 'raise', actor: { id: 'tester', roles: ['platform_admin'] } },
    });
    expect(update.statusCode).toBe(200);
    expect(update.json()).toMatchObject({ key, value: 20, version: 2 });
    expect(cache.getInt(key, 0)).toBe(20);
    expect(cache.versionOf(key)).toBe(2);

    const rollback = await app.inject({
      method: 'POST',
      url: `/api/admin/config/${key}/rollback?${readActor}`,
      payload: { target_version: 1, actor: { id: 'tester', roles: ['platform_admin'] } },
    });
    expect(rollback.statusCode).toBe(200);
    expect(rollback.json()).toMatchObject({ key, value: 10, version: 3 });
    expect(cache.getInt(key, 0)).toBe(10);
    expect(cache.versionOf(key)).toBe(3);
    expect(publisher.publish).toHaveBeenCalled();

    const history = await app.inject({
      method: 'GET',
      url: `/api/admin/config/${key}/history?${readActor}`,
    });
    expect(history.statusCode).toBe(200);
    const rows = history.json() as Array<Record<string, unknown>>;
    expect(rows.map((row) => row.version)).toEqual([3, 2, 1]);
    expect(rows[0]).toMatchObject({ value: 10, change_note: 'rollback to v1', changed_by: 'tester' });

    const audit = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE entity_type = 'config_item' AND entity_id = $1 ORDER BY created_at`,
      [key],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['config.update', 'config.rollback']);
  });

  it('enforces 403 / 404 / 422 contracts', async () => {
    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/admin/config/${key}/rollback`,
      payload: { target_version: 1, actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ detail: 'requires platform_admin role' });

    const invalidValue = await app.inject({
      method: 'PUT',
      url: `/api/admin/config/${key}`,
      payload: { value: 200, actor: { id: 'tester', roles: ['platform_admin'] } },
    });
    expect(invalidValue.statusCode).toBe(422);
    expect((invalidValue.json() as { detail: string }).detail).toContain('> max 100');

    const missingKey = await app.inject({
      method: 'GET',
      url: '/api/admin/config/no.such.key/history?actor_id=tester&roles=platform_admin',
    });
    expect(missingKey.statusCode).toBe(404);

    const missingVersion = await app.inject({
      method: 'POST',
      url: `/api/admin/config/${key}/rollback`,
      payload: { target_version: 999, actor: { id: 'tester', roles: ['platform_admin'] } },
    });
    expect(missingVersion.statusCode).toBe(404);
    expect(missingVersion.json()).toEqual({ detail: `${key} v999` });
  });
});
