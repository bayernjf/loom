import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('staff keys, downgrade actions, scene routes, signal weights and categories', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  const modelId = randomUUID();
  const sceneName = `zz-scene-${suffix}`;
  const downgradeCode = `ZZ_TEST_${suffix.toUpperCase()}`;
  const signalName = `zz_${suffix}`;
  const categoryIds: string[] = [];
  const staffKeyIds: string[] = [];
  let app: ReturnType<typeof buildApp>;
  let gateApp: ReturnType<typeof buildApp>;
  let activeFid = '';
  let platformToken = '';
  let dictionaryToken = '';

  async function issueKey(
    targetApp: ReturnType<typeof buildApp>,
    input: { staff_id: string; staff_name: string; roles: string[] },
  ): Promise<Record<string, unknown>> {
    const response = await targetApp.inject({
      method: 'POST',
      url: '/api/admin/staff-keys',
      payload: {
        ...input,
        actor: { id: 'bootstrap-admin', roles: ['platform_admin'] },
      },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as Record<string, unknown>;
    staffKeyIds.push(String(body.key_id));
    return body;
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    gateApp = buildApp({ pool, staffAuthEnabled: true });
    await gateApp.ready();

    await pool.query(
      `INSERT INTO ai_models (model_id, model_code, provider, status, capability)
       VALUES ($1, $2, 'test', 'active', 'chat')`,
      [modelId, `zz-model-${suffix}`],
    );
    const fidRow = await pool.query<{ fid: string }>(
      `SELECT fid FROM g2_fields WHERE status = 'active' LIMIT 1`,
    );
    activeFid = fidRow.rows[0]!.fid;

    const platformKey = await issueKey(app, {
      staff_id: `admin-${suffix}`,
      staff_name: 'Test Admin',
      roles: ['platform_admin', 'operations', 'platform_admin'],
    });
    expect(platformKey.roles).toEqual(['platform_admin', 'operations']);
    expect(String(platformKey.secret).startsWith('loom_staff_')).toBe(true);
    expect(platformKey.key_prefix).toBe(String(platformKey.secret).slice(0, 12));
    platformToken = String(platformKey.secret);

    const dictionaryKey = await issueKey(app, {
      staff_id: `dict-${suffix}`,
      staff_name: 'Test Dictionary Admin',
      roles: ['dictionary_admin'],
    });
    dictionaryToken = String(dictionaryKey.secret);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (gateApp) await gateApp.close();
    await pool.query('DELETE FROM ai_scene_routes WHERE scene = $1', [sceneName]);
    await pool.query('DELETE FROM ai_models WHERE model_id = $1', [modelId]);
    await pool.query('DELETE FROM downgrade_actions WHERE code = $1', [downgradeCode]);
    await pool.query('DELETE FROM c1_signal_weights WHERE signal = $1', [signalName]);
    if (categoryIds.length > 0) {
      await pool.query('DELETE FROM g1_category_templates WHERE category_id = ANY($1)', [categoryIds]);
      await pool.query(
        'DELETE FROM g1_categories WHERE category_id = ANY($1) AND parent_id IS NOT NULL',
        [categoryIds],
      );
      await pool.query('DELETE FROM g1_categories WHERE category_id = ANY($1)', [categoryIds]);
    }
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [staffKeyIds]);
    await pool.query(
      `DELETE FROM audit_logs
        WHERE created_at >= $1
          AND (entity_id = ANY($2) OR entity_id = ANY($3) OR entity_id = $4 OR entity_id = $5 OR entity_id = $6)`,
      [auditStartedAt, staffKeyIds, categoryIds, sceneName, downgradeCode, '_'],
    );
    await pool.end();
  });

  it('issues, lists and revokes staff keys with hashed secrets and audits', async () => {
    const issued = await issueKey(app, {
      staff_id: `revoke-${suffix}`,
      staff_name: 'Revocable',
      roles: ['operations'],
    });
    const keyId = String(issued.key_id);
    const secret = String(issued.secret);
    expect(secret.startsWith('loom_staff_')).toBe(true);
    expect(issued).toMatchObject({
      staff_id: `revoke-${suffix}`,
      staff_name: 'Revocable',
      roles: ['operations'],
      status: 'active',
      last_used_at: null,
      revoked_at: null,
    });
    expect(String(issued.created_at).endsWith('+00:00')).toBe(true);
    const stored = await pool.query<{ key_hash: string }>(
      `SELECT key_hash FROM staff_api_keys WHERE key_id = $1`,
      [keyId],
    );
    expect(stored.rows[0]!.key_hash).not.toBe(secret);
    expect(stored.rows[0]!.key_hash).toHaveLength(64);

    const badRole = await app.inject({
      method: 'POST',
      url: '/api/admin/staff-keys',
      payload: {
        staff_id: 'x',
        staff_name: 'x',
        roles: ['whitelist_owner'],
        actor: { id: 'bootstrap-admin', roles: ['platform_admin'] },
      },
    });
    expect(badRole.statusCode).toBe(422);
    expect(badRole.json()).toEqual({
      detail: 'unknown or non-internal role: whitelist_owner',
    });

    const blankId = await app.inject({
      method: 'POST',
      url: '/api/admin/staff-keys',
      payload: {
        staff_id: '   ',
        staff_name: 'x',
        roles: ['operations'],
        actor: { id: 'bootstrap-admin', roles: ['platform_admin'] },
      },
    });
    expect(blankId.statusCode).toBe(422);
    expect(blankId.json()).toEqual({ detail: 'staff_id must not be empty' });

    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/admin/staff-keys',
      payload: {
        staff_id: 'x',
        staff_name: 'x',
        roles: ['operations'],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(forbidden.statusCode).toBe(403);

    const missingActor = await app.inject({ method: 'GET', url: '/api/admin/staff-keys' });
    expect(missingActor.statusCode).toBe(422);

    const activeList = await app.inject({
      method: 'GET',
      url: '/api/admin/staff-keys?actor_id=admin&roles=platform_admin',
    });
    expect(activeList.statusCode).toBe(200);
    const activeRows = activeList.json() as Array<Record<string, unknown>>;
    expect(activeRows.some((row) => row.key_id === keyId && row.status === 'active')).toBe(true);
    expect(activeRows.every((row) => row.secret === undefined)).toBe(true);

    const revokeNoToken = await app.inject({
      method: 'POST',
      url: `/api/admin/staff-keys/${keyId}/revoke`,
      payload: { actor: { id: 'nope', roles: [] } },
    });
    expect(revokeNoToken.statusCode).toBe(403);

    const revoked = await app.inject({
      method: 'POST',
      url: `/api/admin/staff-keys/${keyId}/revoke`,
      payload: { actor: { id: 'bootstrap-admin', roles: ['platform_admin'] } },
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({ key_id: keyId, status: 'revoked' });
    expect(typeof (revoked.json() as Record<string, unknown>).revoked_at).toBe('string');

    const listWithoutRevoked = await app.inject({
      method: 'GET',
      url: '/api/admin/staff-keys?actor_id=admin&roles=platform_admin',
    });
    expect(
      (listWithoutRevoked.json() as Array<Record<string, unknown>>).some((row) => row.key_id === keyId),
    ).toBe(false);

    const listWithRevoked = await app.inject({
      method: 'GET',
      url: '/api/admin/staff-keys?actor_id=admin&roles=platform_admin&include_revoked=true',
    });
    expect(
      (listWithRevoked.json() as Array<Record<string, unknown>>).some(
        (row) => row.key_id === keyId && row.status === 'revoked',
      ),
    ).toBe(true);

    const revokeAgain = await app.inject({
      method: 'POST',
      url: `/api/admin/staff-keys/${keyId}/revoke`,
      payload: { actor: { id: 'bootstrap-admin', roles: ['platform_admin'] } },
    });
    expect(revokeAgain.statusCode).toBe(200);
    expect(revokeAgain.json()).toMatchObject({ key_id: keyId, status: 'revoked' });

    const missingRevoke = await app.inject({
      method: 'POST',
      url: `/api/admin/staff-keys/${randomUUID()}/revoke`,
      payload: { actor: { id: 'bootstrap-admin', roles: ['platform_admin'] } },
    });
    expect(missingRevoke.statusCode).toBe(404);
    expect(missingRevoke.json()).toEqual({ detail: 'staff API key not found' });

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, keyId],
    );
    expect(audits.rows.filter((row) => row.action === 'staff_api_key.issue')).toHaveLength(1);
    expect(audits.rows.filter((row) => row.action === 'staff_api_key.revoke')).toHaveLength(2);

    const gateMissingToken = await gateApp.inject({
      method: 'GET',
      url: '/api/admin/staff-keys?actor_id=spoof&roles=platform_admin',
    });
    expect(gateMissingToken.statusCode).toBe(401);
    const gateWithToken = await gateApp.inject({
      method: 'GET',
      url: '/api/admin/staff-keys?actor_id=spoof&roles=operations',
      headers: { authorization: `Bearer ${platformToken}` },
    });
    expect(gateWithToken.statusCode).toBe(200);
  });

  it('manages downgrade actions with staff-only writes and archive filtering', async () => {
    const missingActor = await app.inject({ method: 'GET', url: '/api/admin/downgrade-actions' });
    expect(missingActor.statusCode).toBe(422);

    const forbiddenRead = await app.inject({
      method: 'GET',
      url: '/api/admin/downgrade-actions?actor_id=u&roles=product_reviewer',
    });
    expect(forbiddenRead.statusCode).toBe(403);

    const opsRead = await app.inject({
      method: 'GET',
      url: '/api/admin/downgrade-actions?actor_id=ops&roles=operations',
    });
    expect(opsRead.statusCode).toBe(200);

    const payload = { code: `  ${downgradeCode.toLowerCase()} `, name: '  Hold  ', why: '  legal  ' };
    const noToken = await app.inject({
      method: 'PUT',
      url: '/api/admin/downgrade-actions',
      payload,
    });
    expect(noToken.statusCode).toBe(401);

    const wrongRole = await app.inject({
      method: 'PUT',
      url: '/api/admin/downgrade-actions',
      headers: { authorization: `Bearer ${platformToken}` },
      payload,
    });
    expect(wrongRole.statusCode).toBe(403);

    const invalid = await app.inject({
      method: 'PUT',
      url: '/api/admin/downgrade-actions',
      headers: { authorization: `Bearer ${dictionaryToken}` },
      payload: { code: 'bad-code' },
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json()).toEqual({ detail: "code must be UPPER_SNAKE_CASE: 'BAD-CODE'" });

    const upserted = await app.inject({
      method: 'PUT',
      url: '/api/admin/downgrade-actions',
      headers: { authorization: `Bearer ${dictionaryToken}` },
      payload,
    });
    expect(upserted.statusCode).toBe(200);
    expect(upserted.json()).toMatchObject({
      code: downgradeCode,
      name: 'Hold',
      why: 'legal',
      status: 'active',
    });
    expect(String((upserted.json() as Record<string, unknown>).updated_at).endsWith('+00:00')).toBe(true);

    const archiveNoToken = await app.inject({
      method: 'POST',
      url: `/api/admin/downgrade-actions/${downgradeCode}/archive`,
    });
    expect(archiveNoToken.statusCode).toBe(401);

    const archived = await app.inject({
      method: 'POST',
      url: `/api/admin/downgrade-actions/${downgradeCode}/archive`,
      headers: { authorization: `Bearer ${dictionaryToken}` },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({ code: downgradeCode, status: 'archived' });

    const defaultList = await app.inject({
      method: 'GET',
      url: '/api/admin/downgrade-actions?actor_id=ops&roles=operations',
    });
    expect(
      (defaultList.json() as Array<Record<string, unknown>>).some((row) => row.code === downgradeCode),
    ).toBe(false);

    const archivedList = await app.inject({
      method: 'GET',
      url: '/api/admin/downgrade-actions?actor_id=ops&roles=operations&include_archived=true',
    });
    expect(
      (archivedList.json() as Array<Record<string, unknown>>).some(
        (row) => row.code === downgradeCode && row.status === 'archived',
      ),
    ).toBe(true);

    const missingArchive = await app.inject({
      method: 'POST',
      url: '/api/admin/downgrade-actions/ZZ_MISSING_ACTION/archive',
      headers: { authorization: `Bearer ${dictionaryToken}` },
    });
    expect(missingArchive.statusCode).toBe(404);
    expect(missingArchive.json()).toEqual({ detail: 'downgrade action not found' });

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, downgradeCode],
    );
    expect(audits.rows.map((row) => row.action).sort()).toEqual([
      'downgrade_action.archive',
      'downgrade_action.upsert',
    ]);
    expect(audits.rows.find((row) => row.action === 'downgrade_action.upsert')?.detail).toMatchObject({
      name: 'Hold',
      why: 'legal',
      _actor_via: 'staff_token',
    });
  });

  it('lists and upserts AI scene routes with role checks and model validation', async () => {
    const missingActor = await app.inject({ method: 'GET', url: '/api/admin/ai-scene-routes' });
    expect(missingActor.statusCode).toBe(422);

    const forbiddenRead = await app.inject({
      method: 'GET',
      url: '/api/admin/ai-scene-routes?actor_id=u&roles=dictionary_admin',
    });
    expect(forbiddenRead.statusCode).toBe(403);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/admin/ai-scene-routes?actor_id=ops&roles=operations',
    });
    expect(listed.statusCode).toBe(200);
    expect(Array.isArray(listed.json())).toBe(true);

    const wrongRole = await app.inject({
      method: 'PUT',
      url: `/api/admin/ai-scene-routes/${sceneName}`,
      payload: { model_id: modelId, actor: { id: 'u', roles: ['dictionary_admin'] } },
    });
    expect(wrongRole.statusCode).toBe(403);

    const missingModel = await app.inject({
      method: 'PUT',
      url: `/api/admin/ai-scene-routes/${sceneName}`,
      payload: { model_id: randomUUID(), actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(missingModel.statusCode).toBe(422);
    expect(missingModel.json()).toEqual({ detail: 'routed model does not exist' });

    const saved = await app.inject({
      method: 'PUT',
      url: `/api/admin/ai-scene-routes/${sceneName}`,
      payload: { model_id: modelId, actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ scene: sceneName, model_id: modelId });

    const after = await app.inject({
      method: 'GET',
      url: '/api/admin/ai-scene-routes?actor_id=ops&roles=operations',
    });
    expect(
      (after.json() as Array<Record<string, unknown>>).some(
        (row) => row.scene === sceneName && row.model_id === modelId,
      ),
    ).toBe(true);

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, sceneName],
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toMatchObject({
      action: 'ai_scene_route.update',
      detail: { model_id: modelId },
    });
  });

  it('reads and replaces C1 signal weights only when enabled weights sum to 1', async () => {
    const missingActor = await app.inject({ method: 'GET', url: '/api/admin/c1/signal-weights' });
    expect(missingActor.statusCode).toBe(422);

    const forbiddenRead = await app.inject({
      method: 'GET',
      url: '/api/admin/c1/signal-weights?actor_id=u&roles=dictionary_admin',
    });
    expect(forbiddenRead.statusCode).toBe(403);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/admin/c1/signal-weights?actor_id=ops&roles=operations',
    });
    expect(listed.statusCode).toBe(200);
    const rows = listed.json() as Array<Record<string, unknown>>;
    expect(rows.some((row) => row.signal === 'name')).toBe(true);

    const badSum = await app.inject({
      method: 'PUT',
      url: '/api/admin/c1/signal-weights',
      payload: {
        rows: [
          { signal: signalName, signal_name: 'ZZ', enabled: true, weight: 0.5, scoring_method: 'test' },
        ],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(badSum.statusCode).toBe(422);
    expect(badSum.json()).toEqual({
      detail: 'enabled signal weights must sum to 1.0 exactly, got 0.5',
    });

    const zeroEnabled = await app.inject({
      method: 'PUT',
      url: '/api/admin/c1/signal-weights',
      payload: {
        rows: [
          { signal: signalName, signal_name: 'ZZ', enabled: false, weight: 0.5 },
        ],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(zeroEnabled.statusCode).toBe(422);
    expect(zeroEnabled.json()).toEqual({
      detail: 'enabled signal weights must sum to 1.0 exactly, got 0',
    });

    const wrongRole = await app.inject({
      method: 'PUT',
      url: '/api/admin/c1/signal-weights',
      payload: {
        rows: [{ signal: signalName, signal_name: 'ZZ', enabled: true, weight: 1 }],
        actor: { id: 'u', roles: ['dictionary_admin'] },
      },
    });
    expect(wrongRole.statusCode).toBe(403);

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/admin/c1/signal-weights',
      payload: {
        rows: [
          { signal: signalName, signal_name: 'ZZ Signal', enabled: true, weight: 1 },
          { signal: `${signalName}_off`, signal_name: 'ZZ Off', enabled: false, weight: 0.3 },
        ],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ updated: [signalName, `${signalName}_off`] });

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs
        WHERE created_at >= $1 AND action = 'c1.signal_weights_update' AND entity_id = '_'`,
      [auditStartedAt],
    );
    const latest = audits.rows[audits.rows.length - 1];
    expect(latest?.detail).toMatchObject({
      rows: [signalName, `${signalName}_off`],
      enabled_sum: 1,
    });

    const gateNoToken = await gateApp.inject({
      method: 'PUT',
      url: '/api/admin/c1/signal-weights',
      payload: {
        rows: [{ signal: signalName, signal_name: 'ZZ', enabled: true, weight: 1 }],
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(gateNoToken.statusCode).toBe(401);
    const gateWithToken = await gateApp.inject({
      method: 'PUT',
      url: '/api/admin/c1/signal-weights',
      headers: { authorization: `Bearer ${platformToken}` },
      payload: {
        rows: [{ signal: signalName, signal_name: 'ZZ', enabled: true, weight: 1 }],
        actor: { id: 'spoof', roles: ['dictionary_admin'] },
      },
    });
    expect(gateWithToken.statusCode).toBe(200);

    await pool.query('DELETE FROM c1_signal_weights WHERE signal = ANY($1)', [
      [`${signalName}_off`],
    ]);
  });

  it('creates categories and validates template fids, status and audits', async () => {
    const missingActor = await app.inject({ method: 'GET', url: '/api/categories' });
    expect(missingActor.statusCode).toBe(422);

    const forbiddenRead = await app.inject({
      method: 'GET',
      url: '/api/categories?actor_id=ops&roles=operations',
    });
    expect(forbiddenRead.statusCode).toBe(403);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/categories?actor_id=dict&roles=dictionary_admin',
    });
    expect(listed.statusCode).toBe(200);
    expect(Array.isArray(listed.json())).toBe(true);

    const wrongRole = await app.inject({
      method: 'POST',
      url: '/api/categories',
      payload: { name: 'Nope', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(wrongRole.statusCode).toBe(403);

    const unknownParent = await app.inject({
      method: 'POST',
      url: '/api/categories',
      payload: {
        name: 'Child',
        parent_id: 'missing-parent',
        actor: { id: 'dict', roles: ['dictionary_admin'] },
      },
    });
    expect(unknownParent.statusCode).toBe(422);
    expect(unknownParent.json()).toEqual({ detail: 'missing-parent' });

    const parent = await app.inject({
      method: 'POST',
      url: '/api/categories',
      payload: { name: `Parent ${suffix}`, actor: { id: 'dict', roles: ['dictionary_admin'] } },
    });
    expect(parent.statusCode).toBe(201);
    const parentId = String((parent.json() as Record<string, unknown>).category_id);
    categoryIds.push(parentId);

    const child = await app.inject({
      method: 'POST',
      url: '/api/categories',
      payload: {
        name: `Child ${suffix}`,
        parent_id: parentId,
        actor: { id: 'dict', roles: ['dictionary_admin'] },
      },
    });
    expect(child.statusCode).toBe(201);
    const childId = String((child.json() as Record<string, unknown>).category_id);
    categoryIds.push(childId);

    const missingCategory = await app.inject({
      method: 'PUT',
      url: `/api/categories/${randomUUID()}/template`,
      payload: { field_list: [activeFid], actor: { id: 'dict', roles: ['dictionary_admin'] } },
    });
    expect(missingCategory.statusCode).toBe(404);
    expect(missingCategory.json()).toEqual({ detail: 'category not found' });

    const dashFid = await app.inject({
      method: 'PUT',
      url: `/api/categories/${childId}/template`,
      payload: { field_list: ['-'], actor: { id: 'dict', roles: ['dictionary_admin'] } },
    });
    expect(dashFid.statusCode).toBe(422);
    expect(dashFid.json()).toEqual({
      detail: "illegal fid '-': every field must carry a real G2 fid",
    });

    const unknownFid = await app.inject({
      method: 'PUT',
      url: `/api/categories/${childId}/template`,
      payload: { field_list: ['no-such-fid'], actor: { id: 'dict', roles: ['dictionary_admin'] } },
    });
    expect(unknownFid.statusCode).toBe(422);
    expect(unknownFid.json()).toEqual({
      detail: "fids not found among active G2 fields: ['no-such-fid']",
    });

    const badStatus = await app.inject({
      method: 'PUT',
      url: `/api/categories/${childId}/template`,
      payload: {
        field_list: [activeFid],
        status: 'published',
        actor: { id: 'dict', roles: ['dictionary_admin'] },
      },
    });
    expect(badStatus.statusCode).toBe(422);
    expect(badStatus.json()).toEqual({
      detail: 'template status must be draft/approved, got published',
    });

    const saved = await app.inject({
      method: 'PUT',
      url: `/api/categories/${childId}/template`,
      payload: {
        field_list: [activeFid, activeFid],
        status: 'approved',
        actor: { id: 'dict', roles: ['dictionary_admin'] },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ category_id: childId, status: 'approved', fields: 1 });

    const template = await pool.query<{ field_list: unknown; status: string }>(
      `SELECT field_list, status FROM g1_category_templates WHERE category_id = $1`,
      [childId],
    );
    expect(template.rows[0]).toEqual({ field_list: [activeFid], status: 'approved' });

    const audits = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs
        WHERE created_at >= $1 AND entity_id = $2 AND action = 'c1.template_upsert'`,
      [auditStartedAt, childId],
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]?.detail).toMatchObject({ status: 'approved', fields: 1 });

    const categoriesNow = await app.inject({
      method: 'GET',
      url: '/api/categories?actor_id=dict&roles=dictionary_admin',
    });
    const all = categoriesNow.json() as Array<Record<string, unknown>>;
    expect(all.some((row) => row.category_id === parentId && row.parent_id === null)).toBe(true);
    expect(all.some((row) => row.category_id === childId && row.parent_id === parentId)).toBe(true);
  });
});
