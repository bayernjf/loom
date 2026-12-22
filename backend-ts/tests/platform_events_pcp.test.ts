import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('platform dynamic events and pcp routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const platform = `p-${suffix}`;
  const intakeId = randomUUID();
  const productSpaceId = `ps-${suffix}`;
  const tenantId = `t-${suffix}`;
  const packageId = randomUUID();
  const opsStaffId = randomUUID();
  const dictStaffId = randomUUID();
  const opsKeyId = randomUUID();
  const dictKeyId = randomUUID();
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const dictToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const eventIds: string[] = [];
  const createdPcpIds: string[] = [];
  const auditEntityIds: string[] = [packageId];
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  let app: ReturnType<typeof buildApp>;
  let templateCode: string;
  let templateWeights: Record<string, unknown>;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'ops', '["operations"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'dict', '["dictionary_admin"]'::jsonb, $7, $8, 'active')`,
      [
        opsKeyId, opsStaffId, hashKey(opsToken), opsToken.slice(0, 12),
        dictKeyId, dictStaffId, hashKey(dictToken), dictToken.slice(0, 12),
      ],
    );
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'field_pool_planning', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, profile_snapshot)
       VALUES ($1, $2, $3, '{}'::jsonb)`,
      [productSpaceId, tenantId, intakeId],
    );
    const template = await pool.query<{ code: string; weights: Record<string, unknown> }>(
      `SELECT code, weights FROM pcp_templates WHERE status = 'active' ORDER BY code LIMIT 1`,
    );
    templateCode = template.rows[0]!.code;
    templateWeights = template.rows[0]!.weights;
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query(
      `DELETE FROM audit_logs WHERE created_at >= $1 AND entity_id = ANY($2::text[])`,
      [auditStartedAt, [...auditEntityIds, ...createdPcpIds]],
    );
    await pool.query('DELETE FROM packages WHERE package_id = $1', [packageId]);
    if (createdPcpIds.length > 0) {
      await pool.query('DELETE FROM pcp_weight_tables WHERE pcp_id = ANY($1::text[])', [createdPcpIds]);
    }
    await pool.query('DELETE FROM platform_dynamic_events WHERE platform = $1', [platform]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, dictKeyId]]);
    await pool.end();
  });

  it('guards and manages dynamic events with period validation and audit', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/platform-dynamic-events?actor_id=u&roles=product_reviewer',
    });
    expect(forbidden.statusCode).toBe(403);

    const initial = await app.inject({
      method: 'GET',
      url: `/api/admin/platform-dynamic-events?actor_id=u&roles=platform_admin&platform=${platform}`,
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual([]);

    const noToken = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-dynamic-events',
      payload: {
        item: { platform, event_type: 'policy', severity: 'high', effective_start: '2026-12-01T00:00:00Z' },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongToken = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-dynamic-events',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: {
        item: { platform, event_type: 'policy', severity: 'high', effective_start: '2026-12-01T00:00:00Z' },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(wrongToken.statusCode).toBe(403);

    const badPeriod = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-dynamic-events',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: {
          platform, event_type: 'policy', severity: 'high',
          effective_start: '2026-12-10T00:00:00Z', effective_end: '2026-12-01T00:00:00Z',
        },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(badPeriod.statusCode).toBe(422);
    expect(badPeriod.json()).toEqual({ detail: 'effective_end < effective_start' });

    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-dynamic-events',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: {
          platform, slot_id: 'slot-1', event_type: 'policy', severity: 'high',
          effective_start: '2026-12-01T00:00:00Z', effective_end: '2026-12-31T00:00:00Z', note: 'note',
        },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(created.statusCode).toBe(201);
    const event = created.json() as Record<string, unknown>;
    const eventId = String(event.event_id);
    eventIds.push(eventId);
    auditEntityIds.push(eventId);
    expect(event).toMatchObject({
      platform, slot_id: 'slot-1', event_type: 'policy', severity: 'high',
      effective_start: '2026-12-01T00:00:00+00:00', effective_end: '2026-12-31T00:00:00+00:00',
      status: 'active',
    });

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/admin/platform-dynamic-events/${eventId}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: {
          platform, slot_id: 'slot-2', event_type: 'policy', severity: 'low',
          effective_start: '2026-12-02T00:00:00Z', effective_end: null, note: 'updated',
        },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({ slot_id: 'slot-2', severity: 'low', effective_end: null });

    const updateMissing = await app.inject({
      method: 'PUT',
      url: `/api/admin/platform-dynamic-events/${randomUUID()}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { platform, event_type: 'policy', severity: 'low', effective_start: '2026-12-02T00:00:00Z' },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(updateMissing.statusCode).toBe(404);

    const archiveNoToken = await app.inject({
      method: 'DELETE',
      url: `/api/admin/platform-dynamic-events/${eventId}`,
      payload: { actor: { id: 'u', roles: [] } },
    });
    expect(archiveNoToken.statusCode).toBe(401);

    const archived = await app.inject({
      method: 'DELETE',
      url: `/api/admin/platform-dynamic-events/${eventId}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { actor: { id: 'u', roles: [] } },
    });
    expect(archived.statusCode).toBe(204);

    const active = await app.inject({
      method: 'GET',
      url: `/api/admin/platform-dynamic-events?actor_id=u&roles=operations&platform=${platform}`,
    });
    expect(active.json()).toEqual([]);

    const all = await app.inject({
      method: 'GET',
      url: `/api/admin/platform-dynamic-events?actor_id=u&roles=operations&platform=${platform}&status=`,
    });
    expect((all.json() as Array<{ event_id: string; status: string }>)).toEqual([
      expect.objectContaining({ event_id: eventId, status: 'archived' }),
    ]);

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY created_at`,
      [eventId],
    );
    expect(audits.rows.map((row) => row.action)).toEqual([
      'signal.event.created',
      'signal.event.updated',
      'signal.event.archived',
    ]);
  });

  it('creates and updates pcp weights with validation and package reuse audit', async () => {
    const emptyList = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/pcp`,
    });
    expect(emptyList.statusCode).toBe(200);
    expect((emptyList.json() as Array<{ platform: string }>).some((row) => row.platform === platform)).toBe(false);

    const noToken = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/pcp`,
      payload: { platform, weights: { goal: 0.5 }, actor: { id: 'u', roles: [] } },
    });
    expect(noToken.statusCode).toBe(401);

    const missingPs = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/no-such-${suffix}/pcp`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { platform, weights: { goal: 0.5 }, actor: { id: 'u', roles: [] } },
    });
    expect(missingPs.statusCode).toBe(404);

    const missingTemplate = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/pcp`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { platform, template_code: `NO-${suffix}`, actor: { id: 'u', roles: [] } },
    });
    expect(missingTemplate.statusCode).toBe(404);

    const invalidWeights = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/pcp`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        platform, weights: { goal: 0.8, tone: 0.5, bogus: 0.1 },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(invalidWeights.statusCode).toBe(422);
    expect(invalidWeights.json()).toEqual({
      detail: {
        violations: [
          'unknown_weight_keys:bogus',
          'weight_sum_exceeds_1',
        ],
      },
    });

    const created = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/pcp`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { platform, template_code: templateCode, actor: { id: 'u', roles: [] } },
    });
    expect(created.statusCode).toBe(201);
    const pcp = created.json() as Record<string, unknown>;
    const pcpId = String(pcp.pcp_id);
    createdPcpIds.push(pcpId);
    expect(pcp).toMatchObject({
      tenant_id: tenantId,
      product_space_id: productSpaceId,
      platform,
      template_code: templateCode,
      weights: templateWeights,
      status: 'active',
    });

    const duplicate = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${productSpaceId}/pcp`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { platform, weights: { goal: 0.5 }, actor: { id: 'u', roles: [] } },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ detail: `active pcp exists: ${productSpaceId}/${platform}` });

    const list = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/pcp`,
    });
    expect((list.json() as Array<{ pcp_id: string }>).some((row) => row.pcp_id === pcpId)).toBe(true);

    await pool.query(
      `INSERT INTO packages
         (package_id, kind, tenant_id, product_space_id, platform, goal, payload, usage_count)
       VALUES ($1, 'pws', $2, $3, $4, 'ENGAGEMENT', '{}'::jsonb, 7)`,
      [packageId, tenantId, productSpaceId, platform],
    );
    const thresholdRow = await pool.query(
      `SELECT value FROM config_items WHERE key = 'package.reuse_threshold'`,
    );
    const threshold = Number(thresholdRow.rows[0]?.value ?? 20);

    const updateNoToken = await app.inject({
      method: 'PUT',
      url: `/api/pcp/${pcpId}`,
      payload: { weights: { goal: 0.5, tone: 0.3 }, actor: { id: 'u', roles: [] } },
    });
    expect(updateNoToken.statusCode).toBe(401);

    const updateInvalid = await app.inject({
      method: 'PUT',
      url: `/api/pcp/${pcpId}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { weights: { goal: 1.1 }, actor: { id: 'u', roles: [] } },
    });
    expect(updateInvalid.statusCode).toBe(422);
    expect(updateInvalid.json()).toEqual({
      detail: { violations: ['weight_out_of_range:goal', 'weight_sum_exceeds_1'] },
    });

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/pcp/${pcpId}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { weights: { goal: 0.5, tone: 0.3 }, actor: { id: 'u', roles: [] } },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      pcp_id: pcpId, template_code: null, weights: { goal: 0.5, tone: 0.3 },
    });

    const updateMissing = await app.inject({
      method: 'PUT',
      url: `/api/pcp/${randomUUID()}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { weights: { goal: 0.5 }, actor: { id: 'u', roles: [] } },
    });
    expect(updateMissing.statusCode).toBe(404);

    const pcpAudit = await pool.query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM audit_logs WHERE entity_id = $1 AND action = 'pcp.update'`,
      [pcpId],
    );
    expect(pcpAudit.rows[0]?.detail).toMatchObject({
      before: templateWeights,
      after: { goal: 0.5, tone: 0.3 },
    });
    const packageAudit = await pool.query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM audit_logs WHERE entity_id = $1 AND action = 'package.reuse_threshold_reached'`,
      [packageId],
    );
    expect(packageAudit.rows[0]?.detail).toMatchObject({
      trigger: 'pcp_update',
      kind: 'pws',
      platform,
      goal: 'ENGAGEMENT',
      pcp_id: pcpId,
      usage_count: 7,
      threshold,
    });
  });
});
