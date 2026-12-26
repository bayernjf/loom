import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('packages CRUD and reuse-pending routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const intakeId = randomUUID();
  const productSpaceId = `ps-${suffix}`;
  const tenantId = `t-${suffix}`;
  const opsKeyId = randomUUID();
  const platformKeyId = randomUUID();
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const platformToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  const packageIds: string[] = [];
  let goalCode = '';
  let app: ReturnType<typeof buildApp>;

  const payload = {
    goal: 'trust',
    stage: 'awareness',
    angle: 'proof',
    intensity: 'low',
    cta: 'learn_more',
    emotion: 'calm',
  };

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
        opsKeyId, randomUUID(), hashKey(opsToken), opsToken.slice(0, 12),
        platformKeyId, randomUUID(), hashKey(platformToken), platformToken.slice(0, 12),
      ],
    );
    const goal = await pool.query<{ code: string }>(
      `SELECT code FROM content_goals WHERE status = 'active' ORDER BY code LIMIT 1`,
    );
    goalCode = goal.rows[0]!.code;
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (packageIds.length > 0) {
      await pool.query('DELETE FROM packages WHERE package_id = ANY($1)', [packageIds]);
    }
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, platformKeyId]]);
    await pool.query(
      `DELETE FROM audit_logs
        WHERE created_at >= $1 AND entity_id = ANY($2)`,
      [auditStartedAt, packageIds],
    );
    await pool.end();
  });

  it('creates, validates, updates, archives and surfaces packages with audits and reuse gate', async () => {
    const initial = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/packages`,
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual([]);

    const noToken = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/packages`,
      payload: {
        item: { kind: 'csp', platform: 'tiktok', goal: goalCode, payload },
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongRole = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/packages`,
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        item: { kind: 'csp', platform: 'tiktok', goal: goalCode, payload },
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(wrongRole.statusCode).toBe(403);

    const missingPsId = randomUUID();
    const missingPs = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${missingPsId}/packages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { kind: 'csp', platform: 'tiktok', goal: goalCode, payload },
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(missingPs.statusCode).toBe(404);
    expect(missingPs.json()).toEqual({ detail: `product space not found: ${missingPsId}` });

    const unknownKind = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/packages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { kind: 'bad', platform: 'tiktok', goal: goalCode, payload },
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(unknownKind.statusCode).toBe(422);
    expect(unknownKind.json()).toEqual({ detail: { violations: ['unknown_kind:bad'] } });

    const missingGoal = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/packages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { kind: 'csp', platform: 'tiktok', goal: 'NO_SUCH_GOAL', payload },
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(missingGoal.statusCode).toBe(404);
    expect(missingGoal.json()).toEqual({ detail: 'goal not found or archived: NO_SUCH_GOAL' });

    const badPayload = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/packages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { kind: 'csp', platform: 'tiktok', goal: goalCode, payload: { goal: 'x', zzz: 1 } },
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(badPayload.statusCode).toBe(422);
    expect(badPayload.json()).toEqual({
      detail: {
        violations: [
          'missing_payload_keys:stage,angle,intensity,cta,emotion',
          'unknown_payload_keys:zzz',
        ],
      },
    });

    const created = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/packages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { kind: 'csp', platform: 'tiktok', goal: goalCode, payload, conf: 0.8 },
        actor: { id: 'spoof', roles: ['dictionary_admin'] },
      },
    });
    expect(created.statusCode).toBe(201);
    const pkg = created.json() as Record<string, unknown>;
    packageIds.push(String(pkg.package_id));
    expect(pkg).toMatchObject({
      kind: 'csp',
      tenant_id: tenantId,
      product_space_id: productSpaceId,
      platform: 'tiktok',
      goal: goalCode,
      payload,
      conf: 0.8,
      gate: 'approved',
      status: 'active',
      usage_count: 0,
    });

    const duplicate = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/packages`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { kind: 'csp', platform: 'tiktok', goal: goalCode, payload },
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({
      detail: `active package exists for triple: ${productSpaceId}/tiktok/${goalCode}/csp`,
    });

    const filteredOut = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/packages?platform=amazon`,
    });
    expect(filteredOut.json()).toEqual([]);

    await pool.query(`UPDATE packages SET usage_count = 20 WHERE package_id = $1`, [pkg.package_id]);
    const pending = await app.inject({
      method: 'GET',
      url: '/api/admin/packages/reuse-pending?actor_id=ops&roles=operations',
    });
    expect(pending.statusCode).toBe(200);
    const pendingRows = pending.json() as Array<Record<string, unknown>>;
    expect(pendingRows).toContainEqual({
      package_id: pkg.package_id,
      kind: 'csp',
      tenant_id: tenantId,
      product_space_id: productSpaceId,
      platform: 'tiktok',
      goal: goalCode,
      usage_count: 20,
      threshold: 20,
    });

    const pendingForbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/packages/reuse-pending?actor_id=u&roles=dictionary_admin',
    });
    expect(pendingForbidden.statusCode).toBe(403);

    const updateNoToken = await app.inject({
      method: 'PUT',
      url: `/api/packages/${pkg.package_id}`,
      payload: { payload: { ...payload, cta: 'buy' }, actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(updateNoToken.statusCode).toBe(401);

    const updateBadPayload = await app.inject({
      method: 'PUT',
      url: `/api/packages/${pkg.package_id}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { payload: { goal: 'x' }, actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(updateBadPayload.statusCode).toBe(422);

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/packages/${pkg.package_id}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        payload: { ...payload, cta: 'buy' },
        conf: 0.6,
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      package_id: pkg.package_id,
      payload: { ...payload, cta: 'buy' },
      conf: 0.6,
      usage_count: 0,
    });

    const pendingAfterReset = await app.inject({
      method: 'GET',
      url: '/api/admin/packages/reuse-pending?actor_id=ops&roles=operations',
    });
    expect(
      (pendingAfterReset.json() as Array<Record<string, unknown>>).some(
        (row) => row.package_id === pkg.package_id,
      ),
    ).toBe(false);

    const archiveNoToken = await app.inject({
      method: 'DELETE',
      url: `/api/packages/${pkg.package_id}`,
      payload: { actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(archiveNoToken.statusCode).toBe(401);

    const archived = await app.inject({
      method: 'DELETE',
      url: `/api/packages/${pkg.package_id}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(archived.statusCode).toBe(204);

    const activeList = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/packages`,
    });
    expect(activeList.json()).toEqual([]);

    const archivedList = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/packages?status=archived`,
    });
    expect(
      (archivedList.json() as Array<Record<string, unknown>>).some(
        (row) => row.package_id === pkg.package_id && row.status === 'archived',
      ),
    ).toBe(true);

    const missingUpdate = await app.inject({
      method: 'PUT',
      url: `/api/packages/${randomUUID()}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { payload, actor: { id: 'spoof', roles: ['operations'] } },
    });
    expect(missingUpdate.statusCode).toBe(404);

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, pkg.package_id],
    );
    expect(audits.rows.map((row) => row.action).sort()).toEqual([
      'package.archive',
      'package.create',
      'package.reuse_reset',
      'package.update',
    ]);
  });
});
