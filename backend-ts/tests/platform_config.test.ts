import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('platform adaptation config routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  const opsStaffId = randomUUID();
  const dictStaffId = randomUUID();
  const opsKeyId = randomUUID();
  const dictKeyId = randomUUID();
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const dictToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const slotType = `t_slot_${suffix}`;
  const goal = 'ENGAGEMENT';
  const poolKey = 'tone';
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  let originalFit: Record<string, unknown> | undefined;
  let originalPool: Record<string, unknown> | undefined;
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'ops', '["operations"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'dict', '["dictionary_admin"]'::jsonb, $7, $8, 'active')`,
      [opsKeyId, opsStaffId, hashKey(opsToken), opsToken.slice(0, 12), dictKeyId, dictStaffId, hashKey(dictToken), dictToken.slice(0, 12)],
    );
    originalFit = (await pool.query('SELECT * FROM goal_fit_weights WHERE goal = $1', [goal])).rows[0];
    originalPool = (await pool.query('SELECT * FROM pool_options WHERE pool = $1', [poolKey])).rows[0];
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (originalFit) {
      await pool.query(
        `UPDATE goal_fit_weights SET weights = $2::jsonb, updated_by = $3, updated_at = $4 WHERE goal = $1`,
        [goal, JSON.stringify(originalFit.weights), originalFit.updated_by, originalFit.updated_at],
      );
    } else {
      await pool.query('DELETE FROM goal_fit_weights WHERE goal = $1', [goal]);
    }
    if (originalPool) {
      await pool.query(
        `UPDATE pool_options SET options = $2::jsonb, status = $3, updated_by = $4, updated_at = $5 WHERE pool = $1`,
        [poolKey, JSON.stringify(originalPool.options), originalPool.status, originalPool.updated_by, originalPool.updated_at],
      );
    }
    await pool.query('DELETE FROM slot_type_defaults WHERE slot_type = $1', [slotType]);
    await pool.query(
      `DELETE FROM audit_logs
        WHERE created_at >= $1 AND entity_id = ANY($2::text[])`,
      [auditStartedAt, [goal, slotType, poolKey]],
    );
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, dictKeyId]]);
    await pool.end();
  });

  it('lists and updates fit weights with strict validation and audit', async () => {
    const readForbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/fit-weights?actor_id=u&roles=product_reviewer',
    });
    expect(readForbidden.statusCode).toBe(403);

    const read = await app.inject({
      method: 'GET',
      url: '/api/admin/fit-weights?actor_id=u&roles=operations',
    });
    expect(read.statusCode).toBe(200);

    const noToken = await app.inject({
      method: 'PUT',
      url: '/api/admin/fit-weights',
      payload: { goal, weights: { traffic: 0.4, safe: 0.3, conv: 0.2, load: 0.1 }, actor: { id: 'x', roles: ['operations'] } },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongRole = await app.inject({
      method: 'PUT',
      url: '/api/admin/fit-weights',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: { goal, weights: { traffic: 0.4, safe: 0.3, conv: 0.2, load: 0.1 }, actor: { id: 'x', roles: [] } },
    });
    expect(wrongRole.statusCode).toBe(403);

    const weights = { traffic: 0.4, safe: 0.3, conv: 0.2, load: 0.1 };
    const put = await app.inject({
      method: 'PUT',
      url: '/api/admin/fit-weights',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { goal, weights, actor: { id: 'ignored', roles: [] } },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ goal, weights });

    const badSum = await app.inject({
      method: 'PUT',
      url: '/api/admin/fit-weights',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { goal, weights: { traffic: 0.5, safe: 0.3, conv: 0.2, load: 0.1 }, actor: { id: 'x', roles: [] } },
    });
    expect(badSum.statusCode).toBe(422);
    expect(badSum.json()).toEqual({ detail: { violations: ['weight_sum_not_1'] } });

    const unknownGoal = await app.inject({
      method: 'PUT',
      url: '/api/admin/fit-weights',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { goal: 'NOPE', weights, actor: { id: 'x', roles: [] } },
    });
    expect(unknownGoal.statusCode).toBe(404);
  });

  it('lists/updates slot type defaults and lists pcp templates', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/slot-type-defaults?actor_id=u&roles=platform_admin',
    });
    expect(list.statusCode).toBe(200);

    const put = await app.inject({
      method: 'PUT',
      url: '/api/admin/slot-type-defaults',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        slot_type: slotType,
        daily_limit_min: 2,
        daily_limit_max: 5,
        defaults: { x: 1 },
        actor: { id: 'x', roles: [] },
      },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ slot_type: slotType, daily_limit_min: 2, daily_limit_max: 5, defaults: { x: 1 } });

    const badRange = await app.inject({
      method: 'PUT',
      url: '/api/admin/slot-type-defaults',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { slot_type: slotType, daily_limit_min: 6, daily_limit_max: 5, defaults: {}, actor: { id: 'x', roles: [] } },
    });
    expect(badRange.statusCode).toBe(422);
    expect(badRange.json()).toEqual({ detail: { violations: ['daily_limit_min_gt_max'] } });

    const templates = await app.inject({
      method: 'GET',
      url: '/api/admin/pcp-templates?actor_id=u&roles=operations',
    });
    expect(templates.statusCode).toBe(200);
    expect(Array.isArray(templates.json())).toBe(true);
  });

  it('reads/upserts/archives pool options with dictionary_admin hard gate', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/pool-options?actor_id=u&roles=platform_admin',
    });
    expect(list.statusCode).toBe(200);

    const noToken = await app.inject({
      method: 'PUT',
      url: '/api/admin/pool-options',
      payload: { pool: poolKey, options: ['A'] },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongRole = await app.inject({
      method: 'PUT',
      url: '/api/admin/pool-options',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { pool: poolKey, options: ['A'] },
    });
    expect(wrongRole.statusCode).toBe(403);

    const put = await app.inject({
      method: 'PUT',
      url: '/api/admin/pool-options',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: { pool: ` ${poolKey.toUpperCase()} `, options: [' A ', 'B'] },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ pool: poolKey, options: ['A', 'B'], status: 'active', updated_by: dictStaffId });

    const duplicate = await app.inject({
      method: 'PUT',
      url: '/api/admin/pool-options',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: { pool: poolKey, options: ['A', ' A '] },
    });
    expect(duplicate.statusCode).toBe(422);
    expect(duplicate.json()).toEqual({ detail: 'duplicate option in pool: A' });

    const unknown = await app.inject({
      method: 'PUT',
      url: '/api/admin/pool-options',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: { pool: 'not-a-pool', options: [] },
    });
    expect(unknown.statusCode).toBe(422);

    const archive = await app.inject({
      method: 'POST',
      url: `/api/admin/pool-options/${poolKey}/archive`,
      headers: { authorization: `Bearer ${dictToken}` },
    });
    expect(archive.statusCode).toBe(200);
    expect(archive.json()).toMatchObject({ pool: poolKey, status: 'archived' });

    const missing = await app.inject({
      method: 'POST',
      url: '/api/admin/pool-options/no-such-pool/archive',
      headers: { authorization: `Bearer ${dictToken}` },
    });
    expect(missing.statusCode).toBe(404);
  });
});
