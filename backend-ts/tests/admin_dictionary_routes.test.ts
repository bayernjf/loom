import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('fieldpool routes, cp-law domains and c1 industry thresholds', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const routeName = `zz-fp-${suffix}`;
  const gateRouteName = `zz-gfp-${suffix}`;
  const domainCode = `zzd-${suffix}`;
  const gateDomainCode = `zzgd-${suffix}`;
  const industry = `zzind-${suffix}`;
  const gateIndustry = `zzgind-${suffix}`;
  const dimensionId = randomUUID();
  const opsStaffId = randomUUID();
  const complianceStaffId = randomUUID();
  const opsKeyId = randomUUID();
  const complianceKeyId = randomUUID();
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const complianceToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  const domainIds: string[] = [];
  const intakeId = randomUUID();
  const testProductSpaceId = `ps-${suffix}`;
  const testFieldPoolId = randomUUID();
  let app: ReturnType<typeof buildApp>;
  let poolId = '';

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'ops', '["operations"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'ic', '["internal_compliance"]'::jsonb, $7, $8, 'active')`,
      [
        opsKeyId, opsStaffId, hashKey(opsToken), opsToken.slice(0, 12),
        complianceKeyId, complianceStaffId, hashKey(complianceToken), complianceToken.slice(0, 12),
      ],
    );
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'field_pool_planning', '{}'::jsonb)`,
      [intakeId, `t-${suffix}`],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, profile_snapshot)
       VALUES ($1, $2, $3, '{}'::jsonb)`,
      [testProductSpaceId, `t-${suffix}`, intakeId],
    );
    await pool.query(
      `INSERT INTO field_pools
         (pool_id, tenant_id, product_space_id, gate, compliant, violations, target_atom_min, target_atom_max)
       VALUES ($1, $2, $3, 'planning', true, '[]'::jsonb, 1, 10)`,
      [testFieldPoolId, `t-${suffix}`, testProductSpaceId],
    );
    poolId = testFieldPoolId;
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM fp_dimensions WHERE dimension_id = $1', [dimensionId]);
    await pool.query('DELETE FROM field_pools WHERE pool_id = $1', [testFieldPoolId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [testProductSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM fp_source_routes WHERE route = ANY($1)', [[routeName, gateRouteName]]);
    await pool.query(
      `DELETE FROM cp_law_sensitive_domains WHERE code = ANY($1) OR domain_id = ANY($2)`,
      [[domainCode, gateDomainCode], domainIds],
    );
    await pool.query(
      'DELETE FROM c1_industry_thresholds WHERE industry = ANY($1)',
      [[industry, gateIndustry]],
    );
    await pool.query(
      `DELETE FROM audit_logs
        WHERE created_at >= $1
          AND entity_type = ANY($2)
          AND entity_id = ANY($3)`,
      [
        auditStartedAt,
        ['fp_source_route', 'cp_law_sensitive_domain', 'c1_industry_thresholds'],
        [routeName, gateRouteName, industry, gateIndustry, ...domainIds],
      ],
    );
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, complianceKeyId]]);
    await pool.end();
  });

  it('guards and upserts fp source routes, protects routes referenced by dimensions', async () => {
    const missingActor = await app.inject({ method: 'GET', url: '/api/admin/fp-source-routes' });
    expect(missingActor.statusCode).toBe(422);

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/fp-source-routes?actor_id=u&roles=dictionary_admin',
    });
    expect(forbidden.statusCode).toBe(403);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/admin/fp-source-routes?actor_id=u&roles=operations',
    });
    expect(listed.statusCode).toBe(200);
    expect(Array.isArray(listed.json())).toBe(true);

    const noRole = await app.inject({
      method: 'PUT',
      url: `/api/admin/fp-source-routes/${routeName}`,
      payload: { item: { route: routeName, name: 'A' }, actor: { id: 'n', roles: [] } },
    });
    expect(noRole.statusCode).toBe(403);

    const mismatch = await app.inject({
      method: 'PUT',
      url: `/api/admin/fp-source-routes/${routeName}`,
      payload: {
        item: { route: `${routeName}-other`, name: 'A' },
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(mismatch.statusCode).toBe(422);
    expect(mismatch.json()).toEqual({ detail: 'route in path and body must match' });

    const created = await app.inject({
      method: 'PUT',
      url: `/api/admin/fp-source-routes/${routeName}`,
      payload: {
        item: { route: routeName, name: 'Route A', enabled: true, sort_order: 7 },
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toEqual({ route: routeName });

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/admin/fp-source-routes/${routeName}`,
      payload: {
        item: { route: routeName, name: 'Route B', enabled: false, sort_order: 3 },
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(updated.statusCode).toBe(200);
    const after = await app.inject({
      method: 'GET',
      url: '/api/admin/fp-source-routes?actor_id=u&roles=operations',
    });
    expect((after.json() as Array<Record<string, unknown>>).find((row) => row.route === routeName)).toEqual({
      route: routeName,
      name: 'Route B',
      enabled: false,
      sort_order: 3,
    });

    await pool.query(
      `INSERT INTO fp_dimensions
         (dimension_id, pool_id, role, source_route, source_ref, field_name,
          confidence, needs_detail, dup, status, sort_order)
       VALUES ($1, $2, 'hook', $3, 'ref', 'field', 0.9, false, false, 'active', 0)`,
      [dimensionId, poolId, routeName],
    );
    const inUse = await app.inject({
      method: 'DELETE',
      url: `/api/admin/fp-source-routes/${routeName}`,
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(inUse.statusCode).toBe(409);
    expect(inUse.json()).toEqual({ detail: 'route is referenced by dimensions' });

    await pool.query('DELETE FROM fp_dimensions WHERE dimension_id = $1', [dimensionId]);
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/admin/fp-source-routes/${routeName}`,
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ deleted: routeName });

    const removedAgain = await app.inject({
      method: 'DELETE',
      url: `/api/admin/fp-source-routes/${routeName}`,
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(removedAgain.statusCode).toBe(200);
    expect(removedAgain.json()).toEqual({ deleted: routeName });

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, routeName],
    );
    expect(audits.rows.filter((row) => row.action === 'fp.route_upsert')).toHaveLength(2);
    expect(audits.rows.filter((row) => row.action === 'fp.route_delete')).toHaveLength(1);
    expect(
      audits.rows.find((row) => row.action === 'fp.route_upsert' && row.detail.name === 'Route B')?.detail,
    ).toMatchObject({
      name: 'Route B',
      enabled: false,
      _actor_via: 'declared',
    });
  });

  it('guards cp-law domain CRUD, duplicate codes and soft archive/reactivation', async () => {
    const missingActor = await app.inject({ method: 'GET', url: '/api/admin/cp-law-domains' });
    expect(missingActor.statusCode).toBe(422);

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/cp-law-domains?actor_id=u&roles=operations',
    });
    expect(forbidden.statusCode).toBe(403);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/admin/cp-law-domains?actor_id=u&roles=internal_compliance',
    });
    expect(listed.statusCode).toBe(200);
    expect(Array.isArray(listed.json())).toBe(true);

    const wrongRole = await app.inject({
      method: 'POST',
      url: '/api/admin/cp-law-domains',
      payload: { item: { code: domainCode, name: '膳食' }, actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(wrongRole.statusCode).toBe(403);

    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/cp-law-domains',
      payload: {
        item: { code: domainCode, name: '膳食补充' },
        actor: { id: 'ic', roles: ['internal_compliance'] },
      },
    });
    expect(created.statusCode).toBe(200);
    const domain = created.json() as { domain_id: string; code: string; name: string; status: string };
    expect(domain).toMatchObject({ code: domainCode, name: '膳食补充', status: 'active' });
    domainIds.push(domain.domain_id);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/admin/cp-law-domains',
      payload: {
        item: { code: domainCode, name: 'x' },
        actor: { id: 'ic', roles: ['internal_compliance'] },
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ detail: `domain code exists: ${domainCode}` });

    const archived = await app.inject({
      method: 'DELETE',
      url: `/api/admin/cp-law-domains/${domain.domain_id}`,
      payload: { actor: { id: 'ic', roles: ['internal_compliance'] } },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toEqual({ archived: domain.domain_id });

    const active = await app.inject({
      method: 'GET',
      url: '/api/admin/cp-law-domains?actor_id=u&roles=internal_compliance',
    });
    expect((active.json() as Array<{ code: string }>).some((row) => row.code === domainCode)).toBe(false);

    const reactivated = await app.inject({
      method: 'PUT',
      url: `/api/admin/cp-law-domains/${domain.domain_id}`,
      payload: {
        item: { code: domainCode, name: '膳食更新' },
        actor: { id: 'ic', roles: ['internal_compliance'] },
      },
    });
    expect(reactivated.statusCode).toBe(200);
    expect(reactivated.json()).toEqual({
      domain_id: domain.domain_id,
      code: domainCode,
      name: '膳食更新',
      status: 'active',
    });

    const missing = await app.inject({
      method: 'DELETE',
      url: `/api/admin/cp-law-domains/${randomUUID()}`,
      payload: { actor: { id: 'ic', roles: ['internal_compliance'] } },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'domain not found' });

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, domain.domain_id],
    );
    expect(audits.rows.map((row) => row.action).sort()).toEqual([
      'cplaw.domain_archive',
      'cplaw.domain_create',
      'cplaw.domain_update',
    ]);
  });

  it('guards c1 industry CRUD, validation and default-tier protection', async () => {
    const missingActor = await app.inject({ method: 'GET', url: '/api/admin/c1/industries' });
    expect(missingActor.statusCode).toBe(422);

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/c1/industries?actor_id=u&roles=dictionary_admin',
    });
    expect(forbidden.statusCode).toBe(403);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/admin/c1/industries?actor_id=u&roles=operations',
    });
    expect(listed.statusCode).toBe(200);
    expect(Array.isArray(listed.json())).toBe(true);

    const wrongRole = await app.inject({
      method: 'POST',
      url: '/api/admin/c1/industries',
      payload: {
        item: { industry, threshold: 0.8 },
        actor: { id: 'nobody', roles: [] },
      },
    });
    expect(wrongRole.statusCode).toBe(403);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/admin/c1/industries',
      payload: {
        item: { industry, threshold: 0 },
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(invalid.statusCode).toBe(422);

    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/c1/industries',
      payload: {
        item: { industry, keywords: ['beauty'], threshold: 0.8 },
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({ industry });

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/admin/c1/industries',
      payload: {
        item: { industry, threshold: 0.8 },
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ detail: 'industry already exists' });

    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/admin/c1/industries/${industry}`,
      payload: {
        keywords: ['beauty', 'skincare'],
        threshold: 0.65,
        sensitive: true,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toEqual({ industry, threshold: 0.65 });

    const after = await app.inject({
      method: 'GET',
      url: '/api/admin/c1/industries?actor_id=u&roles=operations',
    });
    expect((after.json() as Array<Record<string, unknown>>).find((row) => row.industry === industry)).toEqual({
      industry,
      keywords: ['beauty', 'skincare'],
      threshold: 0.65,
      sensitive: true,
      enabled: true,
      is_default: false,
    });

    const protectedDefault = await app.inject({
      method: 'DELETE',
      url: '/api/admin/c1/industries/general',
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(protectedDefault.statusCode).toBe(409);

    const missing = await app.inject({
      method: 'PATCH',
      url: `/api/admin/c1/industries/zz-missing-${suffix}`,
      payload: { threshold: 0.5, actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: `zz-missing-${suffix}` });

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/admin/c1/industries/${industry}`,
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(removed.statusCode).toBe(204);

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, industry],
    );
    expect(audits.rows.map((row) => row.action).sort()).toEqual([
      'c1.industry_create',
      'c1.industry_delete',
      'c1.industry_update',
    ]);
    expect(audits.rows.find((row) => row.action === 'c1.industry_update')?.detail).toMatchObject({
      keywords: ['beauty', 'skincare'],
      threshold: 0.65,
      sensitive: true,
    });
  });

  it('requires verified staff tokens and roles when the staff auth gate is enabled', async () => {
    const gateApp = buildApp({ pool, staffAuthEnabled: true });
    await gateApp.ready();
    try {
      const noTokenRead = await gateApp.inject({
        method: 'GET',
        url: '/api/admin/fp-source-routes?actor_id=spoof&roles=operations',
      });
      expect(noTokenRead.statusCode).toBe(401);

      const wrongRoleRead = await gateApp.inject({
        method: 'GET',
        url: '/api/admin/fp-source-routes?actor_id=spoof&roles=operations',
        headers: { authorization: `Bearer ${complianceToken}` },
      });
      expect(wrongRoleRead.statusCode).toBe(403);

      const opsRead = await gateApp.inject({
        method: 'GET',
        url: '/api/admin/fp-source-routes?actor_id=spoof&roles=dictionary_admin',
        headers: { authorization: `Bearer ${opsToken}` },
      });
      expect(opsRead.statusCode).toBe(200);

      const noTokenWrite = await gateApp.inject({
        method: 'PUT',
        url: `/api/admin/fp-source-routes/${gateRouteName}`,
        payload: {
          item: { route: gateRouteName, name: 'Gate A' },
          actor: { id: 'spoof', roles: ['operations'] },
        },
      });
      expect(noTokenWrite.statusCode).toBe(401);

      const gatedWrite = await gateApp.inject({
        method: 'PUT',
        url: `/api/admin/fp-source-routes/${gateRouteName}`,
        headers: { authorization: `Bearer ${opsToken}` },
        payload: {
          item: { route: gateRouteName, name: 'Gate B' },
          actor: { id: 'spoof', roles: [] },
        },
      });
      expect(gatedWrite.statusCode).toBe(200);
      const routeAudit = await pool.query<{ actor_id: string; actor_roles: string[]; detail: Record<string, unknown> }>(
        `SELECT actor_id, actor_roles, detail FROM audit_logs
          WHERE created_at >= $1 AND action = 'fp.route_upsert' AND entity_id = $2`,
        [auditStartedAt, gateRouteName],
      );
      expect(routeAudit.rows[0]).toMatchObject({
        actor_id: opsStaffId,
        actor_roles: ['operations'],
      });
      expect(routeAudit.rows[0]?.detail._actor_via).toBe('staff_token');

      const cpNoToken = await gateApp.inject({
        method: 'GET',
        url: '/api/admin/cp-law-domains?actor_id=spoof&roles=internal_compliance',
      });
      expect(cpNoToken.statusCode).toBe(401);

      const cpWrongRole = await gateApp.inject({
        method: 'GET',
        url: '/api/admin/cp-law-domains?actor_id=spoof&roles=internal_compliance',
        headers: { authorization: `Bearer ${opsToken}` },
      });
      expect(cpWrongRole.statusCode).toBe(403);

      const cpCreate = await gateApp.inject({
        method: 'POST',
        url: '/api/admin/cp-law-domains',
        headers: { authorization: `Bearer ${complianceToken}` },
        payload: {
          item: { code: gateDomainCode, name: 'Gated domain' },
          actor: { id: 'spoof', roles: [] },
        },
      });
      expect(cpCreate.statusCode).toBe(200);
      const gateDomainId = (cpCreate.json() as { domain_id: string }).domain_id;
      domainIds.push(gateDomainId);
      const cpAudit = await pool.query<{ actor_id: string; actor_roles: string[] }>(
        `SELECT actor_id, actor_roles FROM audit_logs
          WHERE created_at >= $1 AND action = 'cplaw.domain_create' AND entity_id = $2`,
        [auditStartedAt, gateDomainId],
      );
      expect(cpAudit.rows[0]).toMatchObject({
        actor_id: complianceStaffId,
        actor_roles: ['internal_compliance'],
      });

      const c1NoToken = await gateApp.inject({
        method: 'GET',
        url: '/api/admin/c1/industries?actor_id=spoof&roles=operations',
      });
      expect(c1NoToken.statusCode).toBe(401);
      const c1Gated = await gateApp.inject({
        method: 'POST',
        url: '/api/admin/c1/industries',
        headers: { authorization: `Bearer ${opsToken}` },
        payload: {
          item: { industry: gateIndustry, threshold: 0.7 },
          actor: { id: 'spoof', roles: [] },
        },
      });
      expect(c1Gated.statusCode).toBe(201);
      const c1Audit = await pool.query<{ actor_id: string }>(
        `SELECT actor_id FROM audit_logs
          WHERE created_at >= $1 AND action = 'c1.industry_create' AND entity_id = $2`,
        [auditStartedAt, gateIndustry],
      );
      expect(c1Audit.rows[0]?.actor_id).toBe(opsStaffId);
    } finally {
      await gateApp.close();
    }
  });
});