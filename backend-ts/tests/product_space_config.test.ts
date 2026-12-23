import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('product space pool config and target languages routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const intakeId = randomUUID();
  const productSpaceId = `ps-${suffix}`;
  const tenantId = `t-${suffix}`;
  const opsKeyId = randomUUID();
  const platformKeyId = randomUUID();
  const opsStaffId = randomUUID();
  const platformStaffId = randomUUID();
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const platformToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'field_pool_planning', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, profile_snapshot)
       VALUES ($1, $2, $3, '{}'::jsonb)`,
      [productSpaceId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'ops', '["operations"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'platform', '["platform_admin"]'::jsonb, $7, $8, 'active')`,
      [
        opsKeyId, opsStaffId, hashKey(opsToken), opsToken.slice(0, 12),
        platformKeyId, platformStaffId, hashKey(platformToken), platformToken.slice(0, 12),
      ],
    );
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM pwc_pool_configs WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, platformKeyId]]);
    await pool.query(
      `DELETE FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, productSpaceId],
    );
    await pool.end();
  });

  it('returns default and configured PWC pool settings with audit', async () => {
    const unknown = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${randomUUID()}/pwc-pool-config`,
    });
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json()).toEqual({
      capacity: 100,
      target_platforms: [],
      high_reuse_n: null,
      configured: false,
    });

    const initial = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/pwc-pool-config`,
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({
      capacity: 100,
      target_platforms: [],
      high_reuse_n: null,
      configured: false,
    });

    const wrongRole = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${productSpaceId}/pwc-pool-config`,
      payload: {
        capacity: 20,
        target_platforms: ['tiktok'],
        high_reuse_n: 2,
        actor: { id: 'u', roles: ['dictionary_admin'] },
      },
    });
    expect(wrongRole.statusCode).toBe(403);
    expect(wrongRole.json()).toEqual({ detail: 'pool config requires operations role' });

    const missingPs = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${randomUUID()}/pwc-pool-config`,
      payload: {
        capacity: 20,
        target_platforms: [],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(missingPs.statusCode).toBe(404);
    expect(missingPs.json()).toEqual({ detail: 'product space not found' });

    const tooSmall = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${productSpaceId}/pwc-pool-config`,
      payload: {
        capacity: 0,
        target_platforms: [],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(tooSmall.statusCode).toBe(422);

    const saved = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${productSpaceId}/pwc-pool-config`,
      payload: {
        target_platforms: ['tiktok', 'amazon'],
        high_reuse_n: 3,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      capacity: null,
      target_platforms: ['tiktok', 'amazon'],
      high_reuse_n: 3,
      configured: true,
    });

    const stored = await pool.query<{ capacity: number | null; updated_by: string; target_platforms: string[] }>(
      `SELECT capacity, updated_by, target_platforms
         FROM pwc_pool_configs WHERE product_space_id = $1`,
      [productSpaceId],
    );
    expect(stored.rows[0]).toEqual({
      capacity: null,
      updated_by: 'ops',
      target_platforms: ['tiktok', 'amazon'],
    });

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${productSpaceId}/pwc-pool-config`,
      payload: {
        capacity: 50,
        target_platforms: [],
        high_reuse_n: null,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual({
      capacity: 50,
      target_platforms: [],
      high_reuse_n: null,
      configured: true,
    });

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs
        WHERE created_at >= $1 AND entity_id = $2 AND action = 'pwc.pool_config'`,
      [auditStartedAt, productSpaceId],
    );
    expect(audits.rows).toHaveLength(2);
    expect(audits.rows[0]?.detail).toMatchObject({
      capacity: null,
      target_platforms: ['tiktok', 'amazon'],
      high_reuse_n: 3,
      _actor_via: 'declared',
    });
  });

  it('sets target languages through a verified operations staff token', async () => {
    const noToken = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${productSpaceId}/target-languages`,
      payload: {
        languages: ['en'],
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongRole = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${productSpaceId}/target-languages`,
      headers: { authorization: `Bearer ${platformToken}` },
      payload: { languages: ['en'], actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(wrongRole.statusCode).toBe(403);

    const missingPs = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${randomUUID()}/target-languages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { languages: ['en'], actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(missingPs.statusCode).toBe(404);
    expect(missingPs.json()).toEqual({ detail: 'product space not found' });

    const duplicate = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${productSpaceId}/target-languages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { languages: ['en', ' en '], actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(duplicate.statusCode).toBe(422);
    expect(duplicate.json()).toEqual({ detail: 'invalid content language' });

    const saved = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${productSpaceId}/target-languages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        languages: [' en ', '', 'ja'],
        actor: { id: 'spoof', roles: ['dictionary_admin'] },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      product_space_id: productSpaceId,
      target_languages: ['en', 'ja'],
    });

    const stored = await pool.query<{ target_languages: unknown }>(
      `SELECT target_languages FROM product_spaces WHERE product_space_id = $1`,
      [productSpaceId],
    );
    expect(stored.rows[0]?.target_languages).toEqual(['en', 'ja']);

    const cleared = await app.inject({
      method: 'PUT',
      url: `/api/product-spaces/${productSpaceId}/target-languages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { languages: [], actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toEqual({ product_space_id: productSpaceId, target_languages: null });

    const audits = await pool.query<{ action: string; actor_id: string; detail: Record<string, unknown> }>(
      `SELECT action, actor_id, detail FROM audit_logs
        WHERE created_at >= $1 AND entity_id = $2 AND action = 'product_space.target_languages.set'`,
      [auditStartedAt, productSpaceId],
    );
    expect(audits.rows).toHaveLength(2);
    expect(audits.rows[0]).toMatchObject({
      actor_id: opsStaffId,
      detail: { target_languages: ['en', 'ja'], _actor_via: 'staff_token' },
    });
    expect(audits.rows[1]?.detail).toMatchObject({ target_languages: null });
  });
});
