import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { goalMixHealth, windowBounds } from '../src/core/goal_mix.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('content languages and content goal mix routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  const dictStaffId = randomUUID();
  const opsStaffId = randomUUID();
  const dictKeyId = randomUUID();
  const opsKeyId = randomUUID();
  const dictToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const languageCode = `x${suffix.slice(-10)}`;
  const tenantId = `t-${suffix}`.slice(0, 36);
  const productSpaceId = `ps-${suffix}`.slice(0, 36);
  const finalIds = [randomUUID(), randomUUID()];
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'dict', '["dictionary_admin"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'ops', '["operations"]'::jsonb, $7, $8, 'active')`,
      [
        dictKeyId, dictStaffId, hashKey(dictToken), dictToken.slice(0, 12),
        opsKeyId, opsStaffId, hashKey(opsToken), opsToken.slice(0, 12),
      ],
    );
    const now = new Date().toISOString();
    for (const [index, goal] of ['ENGAGEMENT', 'LEGACY_GOAL'].entries()) {
      await pool.query(
        `INSERT INTO final_content_whitelists
           (final_id, tenant_id, product_space_id, pws_id, pwc_id, pcp_id,
            csp_package_id, cstp_package_id, cep_package_id, platform, slot_id,
            goal, score_detail, guards, guards_passed, publish_status, issued_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'csp', 'cstp', 'cep',
                 'tiktok', $7, $8, '{}'::jsonb, '{}'::jsonb, true, 'published', 'tester', $9)`,
        [
          finalIds[index], tenantId, productSpaceId,
          `pws-${index}`, `pwc-${index}`, `pcp-${index}`,
          `slot-${index}`, goal, now,
        ],
      );
    }
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM content_languages WHERE code = $1', [languageCode]);
    await pool.query('DELETE FROM final_content_whitelists WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      `DELETE FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, languageCode],
    );
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[dictKeyId, opsKeyId]]);
    await pool.end();
  });

  it('guards content language read/list and upsert/archive writes', async () => {
    const missingActor = await app.inject({ method: 'GET', url: '/api/admin/content-languages' });
    expect(missingActor.statusCode).toBe(422);

    const forbiddenView = await app.inject({
      method: 'GET',
      url: '/api/admin/content-languages?actor_id=u&roles=operations',
    });
    expect(forbiddenView.statusCode).toBe(403);

    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/content-languages?actor_id=u&roles=dictionary_admin',
    });
    expect(list.statusCode).toBe(200);
    expect(Array.isArray(list.json())).toBe(true);

    const noToken = await app.inject({
      method: 'PUT',
      url: '/api/admin/content-languages',
      payload: { code: languageCode, name: 'Test', markets: [], actor: { id: 'u', roles: ['dictionary_admin'] } },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongToken = await app.inject({
      method: 'PUT',
      url: '/api/admin/content-languages',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { code: languageCode, name: 'Test', markets: [], actor: { id: 'u', roles: ['operations'] } },
    });
    expect(wrongToken.statusCode).toBe(403);

    const upsert = await app.inject({
      method: 'PUT',
      url: '/api/admin/content-languages',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: {
        code: ` ${languageCode} `,
        name: ' Test Language ',
        markets: [' US ', 'GB'],
        actor: { id: 'spoofed', roles: ['dictionary_admin'] },
      },
    });
    expect(upsert.statusCode).toBe(200);
    expect(upsert.json()).toEqual({
      code: languageCode,
      name: 'Test Language',
      markets: ['US', 'GB'],
      status: 'active',
    });

    const invalidMarket = await app.inject({
      method: 'PUT',
      url: '/api/admin/content-languages',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: {
        code: languageCode,
        name: 'Test',
        markets: ['  '],
        actor: { id: 'u', roles: ['dictionary_admin'] },
      },
    });
    expect(invalidMarket.statusCode).toBe(422);
    expect(invalidMarket.json()).toEqual({ detail: 'invalid content language' });

    const archive = await app.inject({
      method: 'POST',
      url: `/api/admin/content-languages/${languageCode}/archive`,
      headers: { authorization: `Bearer ${dictToken}` },
      payload: { actor: { id: 'u', roles: ['dictionary_admin'] } },
    });
    expect(archive.statusCode).toBe(200);
    expect(archive.json()).toEqual({ code: languageCode, status: 'archived' });

    const activeList = await app.inject({
      method: 'GET',
      url: '/api/admin/content-languages?actor_id=u&roles=dictionary_admin',
    });
    expect((activeList.json() as Array<{ code: string }>).some((row) => row.code === languageCode)).toBe(false);

    const fullList = await app.inject({
      method: 'GET',
      url: '/api/admin/content-languages?actor_id=u&roles=dictionary_admin&include_archived=true',
    });
    expect((fullList.json() as Array<{ code: string; status: string }>).find((row) => row.code === languageCode)?.status).toBe('archived');

    const missingArchive = await app.inject({
      method: 'POST',
      url: `/api/admin/content-languages/no-such-${suffix}/archive`,
      headers: { authorization: `Bearer ${dictToken}` },
      payload: { actor: { id: 'u', roles: ['dictionary_admin'] } },
    });
    expect(missingArchive.statusCode).toBe(404);
    expect(missingArchive.json()).toEqual({ detail: 'content language not found' });

    const audits = await pool.query(
      `SELECT action, actor_id, detail FROM audit_logs
        WHERE entity_id = $1 AND created_at >= $2 ORDER BY created_at`,
      [languageCode, auditStartedAt],
    );
    expect(audits.rows.map((row) => row.action)).toEqual([
      'content_language.upsert',
      'content_language.archive',
    ]);
  });

  it('computes content goal mix summary against active goals', async () => {
    const missingTenant = await app.inject({
      method: 'GET',
      url: '/api/admin/content-goal-mix?actor_id=u&roles=operations',
    });
    expect(missingTenant.statusCode).toBe(422);

    const badWindow = await app.inject({
      method: 'GET',
      url: `/api/admin/content-goal-mix?actor_id=u&roles=operations&tenant_id=${tenantId}&date_from=2026-12-10&date_to=2026-12-01`,
    });
    expect(badWindow.statusCode).toBe(422);

    const badDate = await app.inject({
      method: 'GET',
      url: `/api/admin/content-goal-mix?actor_id=u&roles=operations&tenant_id=${tenantId}&date_from=nope`,
    });
    expect(badDate.statusCode).toBe(422);

    const today = new Date().toISOString().slice(0, 10);
    const response = await app.inject({
      method: 'GET',
      url: `/api/admin/content-goal-mix?actor_id=u&roles=operations&tenant_id=${tenantId}&product_space_id=${productSpaceId}&date_from=${today}&date_to=${today}`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      window: { date_from: string; date_to: string; days: number };
      tenant_id: string;
      product_space_id: string | null;
      total: number;
      unmapped_count: number;
      goals: Array<{ code: string; count: number; actual_ratio: number; health: string }>;
      alerts: Array<{ code: string; health: string; bound: number | null }>;
    };
    expect(body.window).toEqual({ date_from: today, date_to: today, days: 1 });
    expect(body.tenant_id).toBe(tenantId);
    expect(body.product_space_id).toBe(productSpaceId);
    expect(body.total).toBe(2);
    expect(body.unmapped_count).toBe(1);
    const engagement = body.goals.find((row) => row.code === 'ENGAGEMENT');
    expect(engagement?.count).toBe(1);
    expect(engagement?.actual_ratio).toBe(0.5);
    expect(body.goals.some((row) => row.code === 'LEGACY_GOAL')).toBe(false);
    for (const alert of body.alerts) {
      expect(['above', 'below']).toContain(alert.health);
    }
  });

  it('evaluates goal health and window bounds', () => {
    expect(goalMixHealth(0, 0, 0.1, 0.2)).toBe('no_data');
    expect(goalMixHealth(5, 10, null, null)).toBe('unconfigured');
    expect(goalMixHealth(8, 10, 0.1, 0.7)).toBe('above');
    expect(goalMixHealth(1, 10, 0.2, 0.8)).toBe('below');
    expect(goalMixHealth(5, 10, 0.4, 0.6)).toBe('within');
    const bounds = windowBounds(null, null, new Date('2026-12-22T05:00:00.000Z'));
    expect(bounds.from).toBe('2026-11-23');
    expect(bounds.to).toBe('2026-12-22');
    expect(bounds.days).toBe(30);
  });
});
