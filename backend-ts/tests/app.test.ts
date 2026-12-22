import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('Loom L0 T0/T1 scaffold (real PG16 + Redis)', () => {
  const config = loadConfig();
  const pool = new Pool({ connectionString: config.databaseDsn });
  const suffix = `${Date.now()}-${randomBytes(4).toString('hex')}`;
  const configKey = `l0spike.${suffix}.value`;
  const staffId = `l0-spike-${suffix}`;
  const adminKeyId = randomUUID();
  const viewerStaffId = `${staffId}-viewer`;
  const viewerKeyId = randomUUID();
  const adminToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const viewerToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  let app: FastifyInstance;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO config_items
         (key, category, value, value_type, validation, source_ref, version)
       VALUES ($1, 'l0spike', '10'::jsonb, 'int', '{"min": 1}'::jsonb, 'L0-T1', 1)`,
      [configKey],
    );
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'L0 Spike Admin', '["platform_admin"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'L0 Spike Viewer', '["operations"]'::jsonb, $7, $8, 'active')`,
      [
        adminKeyId,
        staffId,
        hashKey(adminToken),
        adminToken.slice(0, 12),
        viewerKeyId,
        viewerStaffId,
        hashKey(viewerToken),
        viewerToken.slice(0, 12),
      ],
    );
    app = buildApp({ pool, staffAuthEnabled: true, redis: null });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE entity_id = $1', [configKey]);
    await pool.query('DELETE FROM config_item_versions WHERE key = $1', [configKey]);
    await pool.query('DELETE FROM config_items WHERE key = $1', [configKey]);
    await pool.query('DELETE FROM staff_api_keys WHERE staff_id = ANY($1)', [[staffId, viewerStaffId]]);
    await pool.end();
  });

  it('connects to the real PG16 and Redis dependencies', async () => {
    const one = await pool.query<{ one: number }>('SELECT 1 AS one');
    expect(one.rows[0]?.one).toBe(1);

    const redis = new Redis(config.redisDsn, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
    });
    await redis.connect();
    expect(await redis.ping()).toBe('PONG');
    await redis.quit();
  });

  it('serves /healthz and Prometheus text metrics in Python-compatible shape', async () => {
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok' });

    const metrics = await app.inject({ method: 'GET', url: '/metrics' });
    expect(metrics.statusCode).toBe(200);
    expect(metrics.headers['content-type']).toContain(
      'text/plain; version=0.0.4; charset=utf-8',
    );
    expect(metrics.body).toContain('# HELP up Process is up (1 means running).');
    expect(metrics.body).toContain('# TYPE http_requests_total counter');
    expect(metrics.body).toContain(
      'http_requests_total{method="GET",path="/healthz",status="200"} 1',
    );
    expect(metrics.body).toContain('http_request_duration_seconds_bucket');
    expect(metrics.body).toContain('le="+Inf"');
  });

  it('verifies staff PAT through /api/auth/me and updates last_used_at', async () => {
    const missing = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(missing.statusCode).toBe(401);
    expect(missing.json()).toEqual({ detail: 'staff access token required' });

    const invalid = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${STAFF_KEY_PREFIX}wrong` },
    });
    expect(invalid.statusCode).toBe(401);
    expect(invalid.json()).toEqual({ detail: 'invalid or revoked staff token' });

    const ok = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({
      staff_id: staffId,
      staff_name: 'L0 Spike Admin',
      roles: ['platform_admin'],
    });

    const row = await pool.query<{ last_used_at: Date | null }>(
      'SELECT last_used_at FROM staff_api_keys WHERE key_id = $1',
      [adminKeyId],
    );
    expect(row.rows[0]?.last_used_at).not.toBeNull();
  });

  it('reads config via Kysely with staff auth gate enabled', async () => {
    const denied = await app.inject({
      method: 'GET',
      url: `/api/admin/config?category=l0spike&actor_id=self&roles=platform_admin`,
    });
    expect(denied.statusCode).toBe(401);

    const ok = await app.inject({
      method: 'GET',
      url: `/api/admin/config?category=l0spike&actor_id=self&roles=platform_admin`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(ok.statusCode).toBe(200);
    const rows = ok.json() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: configKey,
      category: 'l0spike',
      value: 10,
      value_type: 'int',
      validation: { min: 1 },
      source_ref: 'L0-T1',
      version: 1,
      updated_by: null,
    });
    expect(String(rows[0]?.updated_at)).toMatch(/\+00:00$/);
  });

  it('writes config with version + audit using verified staff identity', async () => {
    const write = await app.inject({
      method: 'PUT',
      url: `/api/admin/config/${encodeURIComponent(configKey)}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        value: 20,
        change_note: 'L0 spike',
        actor: { id: 'self-reported-id', roles: ['platform_admin'] },
      },
    });
    expect(write.statusCode).toBe(200);
    expect(write.json()).toMatchObject({
      key: configKey,
      value: 20,
      version: 2,
      updated_by: staffId,
    });

    const version = await pool.query(
      'SELECT version, value, change_note, changed_by FROM config_item_versions WHERE key = $1 AND version = 2',
      [configKey],
    );
    expect(version.rows[0]).toMatchObject({
      version: 2,
      value: 20,
      change_note: 'L0 spike',
      changed_by: staffId,
    });

    const audit = await pool.query(
      `SELECT actor_id, actor_roles, action, entity_type, entity_id, detail
         FROM audit_logs
        WHERE entity_id = $1 AND action = 'config.update'`,
      [configKey],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      actor_id: staffId,
      actor_roles: ['platform_admin'],
      action: 'config.update',
      entity_type: 'config_item',
      entity_id: configKey,
    });
    expect(audit.rows[0]?.detail).toMatchObject({
      version: 2,
      value: 20,
      note: 'L0 spike',
      _actor_via: 'staff_token',
    });
  });

  it('enforces role and validation guards', async () => {
    const forbidden = await app.inject({
      method: 'PUT',
      url: `/api/admin/config/${encodeURIComponent(configKey)}`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: {
        value: 21,
        actor: { id: 'viewer', roles: ['platform_admin'] },
      },
    });
    expect(forbidden.statusCode).toBe(403);

    const wrongType = await app.inject({
      method: 'PUT',
      url: `/api/admin/config/${encodeURIComponent(configKey)}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        value: 1.5,
        actor: { id: staffId, roles: ['platform_admin'] },
      },
    });
    expect(wrongType.statusCode).toBe(422);

    const outOfRange = await app.inject({
      method: 'PUT',
      url: `/api/admin/config/${encodeURIComponent(configKey)}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        value: 0,
        actor: { id: staffId, roles: ['platform_admin'] },
      },
    });
    expect(outOfRange.statusCode).toBe(422);

    const missing = await app.inject({
      method: 'GET',
      url: '/api/admin/config/l0spike.unknown?actor_id=self&roles=platform_admin',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'unknown config key l0spike.unknown' });
  });
});