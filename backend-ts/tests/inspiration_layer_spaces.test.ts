import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('inspiration entries and layer spaces routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `insp-${suffix}`;
  const productSpaceId = `insp-ps-${suffix}`;
  const itemName = `zz-layer-${suffix}`;
  const renamedItemName = `zz-layer-ren-${suffix}`;
  const platformStaffId = randomUUID();
  const opsStaffId = randomUUID();
  const platformKeyId = randomUUID();
  const opsKeyId = randomUUID();
  const platformToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  const packageId = randomUUID();
  let app: ReturnType<typeof buildApp>;
  let layerId = '';
  let layerCode = '';
  let layerDimension = '';
  const inspirationIds: string[] = [];
  const layerItemIds: string[] = [];

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'platform', '["platform_admin"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'ops', '["operations"]'::jsonb, $7, $8, 'active')`,
      [
        platformKeyId, platformStaffId, hashKey(platformToken), platformToken.slice(0, 12),
        opsKeyId, opsStaffId, hashKey(opsToken), opsToken.slice(0, 12),
      ],
    );
    const layer = await pool.query<{ layer_id: string; code: string; dimensions: string[] }>(
      `SELECT layer_id, code, dimensions FROM layer_spaces ORDER BY sort_order LIMIT 1`,
    );
    layerId = layer.rows[0]!.layer_id;
    layerCode = layer.rows[0]!.code;
    layerDimension = layer.rows[0]!.dimensions[0]!;
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM inspiration_entries WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM packages WHERE package_id = $1', [packageId]);
    await pool.query('DELETE FROM layer_space_items WHERE item_id = ANY($1)', [layerItemIds]);
    await pool.query(
      `DELETE FROM audit_logs
        WHERE created_at >= $1
          AND (tenant_id = $2 OR entity_id = ANY($3))`,
      [auditStartedAt, tenantId, layerItemIds],
    );
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[platformKeyId, opsKeyId]]);
    await pool.end();
  });

  it('lists, creates, updates and deletes common/product inspiration entries with audits', async () => {
    const missingActor = await app.inject({
      method: 'GET',
      url: `/api/admin/inspiration-entries?tenant_id=${tenantId}`,
    });
    expect(missingActor.statusCode).toBe(422);

    const missingTenant = await app.inject({
      method: 'GET',
      url: '/api/admin/inspiration-entries?actor_id=ops&roles=operations',
    });
    expect(missingTenant.statusCode).toBe(422);

    const forbidden = await app.inject({
      method: 'GET',
      url: `/api/admin/inspiration-entries?tenant_id=${tenantId}&actor_id=u&roles=dictionary_admin`,
    });
    expect(forbidden.statusCode).toBe(403);

    const emptyList = await app.inject({
      method: 'GET',
      url: `/api/admin/inspiration-entries?tenant_id=${tenantId}&actor_id=ops&roles=operations`,
    });
    expect(emptyList.statusCode).toBe(200);
    expect(emptyList.json()).toEqual([]);

    const invalidEnabled = await app.inject({
      method: 'GET',
      url: `/api/admin/inspiration-entries?tenant_id=${tenantId}&actor_id=ops&roles=operations&enabled=maybe`,
    });
    expect(invalidEnabled.statusCode).toBe(422);

    const wrongRole = await app.inject({
      method: 'POST',
      url: '/api/admin/inspiration-entries',
      payload: {
        tenant_id: tenantId,
        layer: 'common',
        content: 'x',
        actor: { id: 'nobody', roles: [] },
      },
    });
    expect(wrongRole.statusCode).toBe(403);

    const productMissingSpace = await app.inject({
      method: 'POST',
      url: '/api/admin/inspiration-entries',
      payload: {
        tenant_id: tenantId,
        layer: 'product',
        content: 'product idea',
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(productMissingSpace.statusCode).toBe(422);
    expect(productMissingSpace.json()).toEqual({
      detail: 'product layer requires product_space_id',
    });

    const commonWithSpace = await app.inject({
      method: 'POST',
      url: '/api/admin/inspiration-entries',
      payload: {
        tenant_id: tenantId,
        layer: 'common',
        product_space_id: productSpaceId,
        content: 'bad common',
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(commonWithSpace.statusCode).toBe(422);
    expect(commonWithSpace.json()).toEqual({
      detail: 'common layer must not set product_space_id',
    });

    const createdCommon = await app.inject({
      method: 'POST',
      url: '/api/admin/inspiration-entries',
      payload: {
        tenant_id: tenantId,
        layer: 'common',
        content: 'common idea',
        tags: ['hook', 'tone'],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(createdCommon.statusCode).toBe(201);
    const commonView = createdCommon.json() as Record<string, unknown>;
    expect(commonView).toMatchObject({
      tenant_id: tenantId,
      layer: 'common',
      product_space_id: null,
      content: 'common idea',
      tags: ['hook', 'tone'],
      enabled: true,
      usage_count: 0,
      updated_at: null,
    });
    expect(typeof commonView.created_at).toBe('string');
    expect(String(commonView.created_at).endsWith('+00:00')).toBe(true);
    const commonId = String(commonView.entry_id);
    inspirationIds.push(commonId);

    const createdProduct = await app.inject({
      method: 'POST',
      url: '/api/admin/inspiration-entries',
      payload: {
        tenant_id: tenantId,
        layer: 'product',
        product_space_id: productSpaceId,
        content: 'product idea',
        tags: [],
        enabled: false,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(createdProduct.statusCode).toBe(201);
    const productView = createdProduct.json() as Record<string, unknown>;
    inspirationIds.push(String(productView.entry_id));
    expect(productView).toMatchObject({
      layer: 'product',
      product_space_id: productSpaceId,
      enabled: false,
      tags: [],
    });

    const filtered = await app.inject({
      method: 'GET',
      url: `/api/admin/inspiration-entries?tenant_id=${tenantId}&layer=product&enabled=false&actor_id=ops&roles=operations`,
    });
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json()).toHaveLength(1);
    expect((filtered.json() as Array<Record<string, unknown>>)[0]!.content).toBe('product idea');

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/admin/inspiration-entries/${commonId}`,
      payload: {
        content: 'updated idea',
        tags: ['new-tag'],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      entry_id: commonId,
      content: 'updated idea',
      tags: ['new-tag'],
      enabled: true,
    });
    expect(typeof (updated.json() as Record<string, unknown>).updated_at).toBe('string');

    const missing = await app.inject({
      method: 'PUT',
      url: `/api/admin/inspiration-entries/${randomUUID()}`,
      payload: { content: 'x', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'inspiration entry not found' });

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/admin/inspiration-entries/${commonId}`,
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ deleted: commonId });

    const missingDelete = await app.inject({
      method: 'DELETE',
      url: `/api/admin/inspiration-entries/${commonId}`,
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(missingDelete.statusCode).toBe(404);

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs
        WHERE created_at >= $1 AND tenant_id = $2 AND entity_type = 'inspiration_entry'`,
      [auditStartedAt, tenantId],
    );
    expect(audits.rows.map((row) => row.action).sort()).toEqual([
      'inspiration.create',
      'inspiration.create',
      'inspiration.delete',
      'inspiration.update',
    ]);
    const updateAudit = audits.rows.find((row) => row.action === 'inspiration.update');
    expect(updateAudit?.detail).toMatchObject({
      content: true,
      tags: true,
      enabled: null,
      _actor_via: 'declared',
    });
  });

  it('lists layer spaces and manages items with impact gates and staff-only writes', async () => {
    const missingActor = await app.inject({ method: 'GET', url: '/api/admin/layer-spaces' });
    expect(missingActor.statusCode).toBe(422);

    const forbiddenRead = await app.inject({
      method: 'GET',
      url: '/api/admin/layer-spaces?actor_id=u&roles=dictionary_admin',
    });
    expect(forbiddenRead.statusCode).toBe(403);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/admin/layer-spaces?actor_id=ops&roles=operations',
    });
    expect(listed.statusCode).toBe(200);
    const layers = listed.json() as Array<Record<string, unknown>>;
    expect(Array.isArray(layers)).toBe(true);
    expect(layers.some((layer) => layer.layer_id === layerId && Array.isArray(layer.items))).toBe(true);

    const noToken = await app.inject({
      method: 'POST',
      url: '/api/admin/layer-spaces/items',
      payload: {
        layer_id: layerId,
        dimension: layerDimension,
        name: itemName,
        status: 'candidate',
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongRoleToken = await app.inject({
      method: 'POST',
      url: '/api/admin/layer-spaces/items',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        layer_id: layerId,
        dimension: layerDimension,
        name: itemName,
        status: 'candidate',
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(wrongRoleToken.statusCode).toBe(403);

    const badDimension = await app.inject({
      method: 'POST',
      url: '/api/admin/layer-spaces/items',
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        layer_id: layerId,
        dimension: 'not-a-dimension',
        name: itemName,
        status: 'candidate',
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(badDimension.statusCode).toBe(422);
    expect(badDimension.json()).toEqual({
      detail: {
        violations: [`unknown_dimension:not-a-dimension:not_in_layer:${layerCode}`],
      },
    });

    const missingStatus = await app.inject({
      method: 'POST',
      url: '/api/admin/layer-spaces/items',
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        layer_id: layerId,
        dimension: layerDimension,
        name: itemName,
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(missingStatus.statusCode).toBe(422);
    expect(missingStatus.json()).toEqual({ detail: { violations: ['invalid_status:None'] } });

    const badStatus = await app.inject({
      method: 'POST',
      url: '/api/admin/layer-spaces/items',
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        layer_id: layerId,
        dimension: layerDimension,
        name: itemName,
        status: 'weird',
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(badStatus.statusCode).toBe(422);
    expect(badStatus.json()).toEqual({ detail: { violations: ['invalid_status:weird'] } });

    const missingLayer = await app.inject({
      method: 'POST',
      url: '/api/admin/layer-spaces/items',
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        layer_id: randomUUID(),
        dimension: layerDimension,
        name: itemName,
        status: 'candidate',
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(missingLayer.statusCode).toBe(404);

    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/layer-spaces/items',
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        layer_id: layerId,
        dimension: layerDimension,
        name: itemName,
        status: 'candidate',
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(created.statusCode).toBe(201);
    const item = created.json() as { item_id: string; layer_id: string; dimension: string; name: string; status: string };
    expect(item).toMatchObject({
      layer_id: layerId,
      dimension: layerDimension,
      name: itemName,
      status: 'candidate',
    });
    layerItemIds.push(item.item_id);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/admin/layer-spaces/items',
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        layer_id: layerId,
        dimension: layerDimension,
        name: itemName,
        status: 'formal',
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({
      detail: `layer space item exists: ${layerId}/${layerDimension}/${itemName}`,
    });

    const impactZero = await app.inject({
      method: 'GET',
      url: `/api/admin/layer-spaces/items/${item.item_id}/impact?actor_id=ops&roles=operations`,
    });
    expect(impactZero.statusCode).toBe(200);
    expect(impactZero.json()).toEqual({ item_id: item.item_id, active_package_refs: 0 });

    await pool.query(
      `INSERT INTO packages
         (package_id, kind, tenant_id, product_space_id, platform, goal, payload, gate, status, usage_count, created_by)
       VALUES ($1, 'csp', $2, $3, $4, 'TRUST', $5::jsonb, 'approved', 'active', 0, 'test')`,
      [packageId, tenantId, productSpaceId, `zz-${suffix}`, JSON.stringify({ nested: [itemName] })],
    );

    const impactOne = await app.inject({
      method: 'GET',
      url: `/api/admin/layer-spaces/items/${item.item_id}/impact?actor_id=ops&roles=operations`,
    });
    expect(impactOne.statusCode).toBe(200);
    expect(impactOne.json()).toEqual({ item_id: item.item_id, active_package_refs: 1 });

    const blockedRename = await app.inject({
      method: 'PUT',
      url: `/api/admin/layer-spaces/items/${item.item_id}`,
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        name: renamedItemName,
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(blockedRename.statusCode).toBe(409);
    expect(blockedRename.json()).toEqual({
      detail: { active_package_refs: 1, impact_confirmed: false },
    });

    const renamed = await app.inject({
      method: 'PUT',
      url: `/api/admin/layer-spaces/items/${item.item_id}`,
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        name: renamedItemName,
        status: 'formal',
        impact_confirmed: true,
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({
      item_id: item.item_id,
      name: renamedItemName,
      status: 'formal',
    });

    await pool.query(
      `UPDATE packages SET payload = $2::jsonb WHERE package_id = $1`,
      [packageId, JSON.stringify({ nested: [renamedItemName] })],
    );

    const blockedArchive = await app.inject({
      method: 'DELETE',
      url: `/api/admin/layer-spaces/items/${item.item_id}`,
      headers: { authorization: `Bearer ${platformToken}` },
      payload: { actor: { id: 'spoof', roles: ['platform_admin'] } },
    });
    expect(blockedArchive.statusCode).toBe(409);
    expect(blockedArchive.json()).toEqual({
      detail: { active_package_refs: 1, impact_confirmed: false },
    });

    const archived = await app.inject({
      method: 'DELETE',
      url: `/api/admin/layer-spaces/items/${item.item_id}`,
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        impact_confirmed: true,
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(archived.statusCode).toBe(204);

    const gone = await app.inject({
      method: 'GET',
      url: `/api/admin/layer-spaces/items/${item.item_id}/impact?actor_id=ops&roles=operations`,
    });
    expect(gone.statusCode).toBe(404);
    expect(gone.json()).toEqual({ detail: `layer space item not found: ${item.item_id}` });

    const revived = await app.inject({
      method: 'POST',
      url: '/api/admin/layer-spaces/items',
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        layer_id: layerId,
        dimension: layerDimension,
        name: renamedItemName,
        status: 'frozen',
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(revived.statusCode).toBe(201);
    expect(revived.json()).toEqual({
      item_id: item.item_id,
      layer_id: layerId,
      dimension: layerDimension,
      name: renamedItemName,
      status: 'frozen',
    });

    await pool.query('DELETE FROM packages WHERE package_id = $1', [packageId]);
    const finalArchive = await app.inject({
      method: 'DELETE',
      url: `/api/admin/layer-spaces/items/${item.item_id}`,
      headers: { authorization: `Bearer ${platformToken}` },
      payload: { actor: { id: 'spoof', roles: ['platform_admin'] } },
    });
    expect(finalArchive.statusCode).toBe(204);

    const audits = await pool.query<{ action: string; actor_id: string; detail: Record<string, unknown> }>(
      `SELECT action, actor_id, detail FROM audit_logs
        WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, item.item_id],
    );
    expect(audits.rows.map((row) => row.action).sort()).toEqual([
      'layer_space.item_archive',
      'layer_space.item_archive',
      'layer_space.item_create',
      'layer_space.item_create',
      'layer_space.item_update',
    ]);
    expect(audits.rows.every((row) => row.actor_id === platformStaffId)).toBe(true);
    expect(audits.rows[0]?.detail._actor_via).toBe('staff_token');
  });
});