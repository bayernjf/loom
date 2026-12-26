import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('skill prompt read and publish routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const skillId = `zz-skill-${suffix}`;
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  const staffKeyId = randomUUID();
  const staffId = `pa-${suffix}`;
  const staffToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  let app: ReturnType<typeof buildApp>;
  let gateApp: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    gateApp = buildApp({ pool, staffAuthEnabled: true });
    await gateApp.ready();
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'Prompt Admin', '["platform_admin"]'::jsonb, $3, $4, 'active')`,
      [staffKeyId, staffId, hashKey(staffToken), staffToken.slice(0, 12)],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    if (gateApp) await gateApp.close();
    await pool.query('DELETE FROM skill_prompt_versions WHERE skill_id = $1', [skillId]);
    await pool.query('DELETE FROM skill_prompts WHERE skill_id = $1', [skillId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [staffKeyId]);
    await pool.query(
      `DELETE FROM audit_logs WHERE created_at >= $1 AND entity_id = $2`,
      [auditStartedAt, skillId],
    );
    await pool.end();
  });

  it('enforces platform_admin view gate and publishes versions with audits', async () => {
    const noActor = await app.inject({ method: 'GET', url: '/api/admin/skill-prompts' });
    expect(noActor.statusCode).toBe(422);

    const opsRead = await app.inject({
      method: 'GET',
      url: '/api/admin/skill-prompts?actor_id=ops&roles=operations',
    });
    expect(opsRead.statusCode).toBe(403);

    const emptyList = await app.inject({
      method: 'GET',
      url: '/api/admin/skill-prompts?actor_id=pa&roles=platform_admin',
    });
    expect(emptyList.statusCode).toBe(200);
    expect((emptyList.json() as Array<{ skill_id: string }>).map((row) => row.skill_id)).not.toContain(
      skillId,
    );

    const opsPublish = await app.inject({
      method: 'POST',
      url: `/api/admin/skill-prompts/${skillId}/versions`,
      payload: {
        template: 'hello',
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(opsPublish.statusCode).toBe(403);

    const emptyTemplate = await app.inject({
      method: 'POST',
      url: `/api/admin/skill-prompts/${skillId}/versions`,
      payload: {
        template: '',
        actor: { id: 'pa', roles: ['platform_admin'] },
      },
    });
    expect(emptyTemplate.statusCode).toBe(422);

    const v1 = await app.inject({
      method: 'POST',
      url: `/api/admin/skill-prompts/${skillId}/versions`,
      payload: {
        template: 'T1 {{x}}',
        change_note: 'first',
        variables: { x: 'string' },
        actor: { id: 'pa', roles: ['platform_admin'] },
      },
    });
    expect(v1.statusCode).toBe(201);
    expect(v1.json()).toMatchObject({
      skill_id: skillId,
      version: 'v0.1',
      change_note: 'first',
      created_by: 'pa',
    });
    expect(v1.json()).not.toHaveProperty('template');
    expect(v1.json()).not.toHaveProperty('variables');

    const v2 = await app.inject({
      method: 'POST',
      url: `/api/admin/skill-prompts/${skillId}/versions`,
      payload: {
        template: 'T2 {{x}}',
        actor: { id: 'pa', roles: ['platform_admin'] },
      },
    });
    expect(v2.statusCode).toBe(201);
    expect(v2.json()).toMatchObject({ version: 'v0.2', change_note: null, created_by: 'pa' });

    const listed = await app.inject({
      method: 'GET',
      url: '/api/admin/skill-prompts?actor_id=pa&roles=platform_admin',
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toContainEqual({ skill_id: skillId, current_version: 'v0.2' });

    const versions = await app.inject({
      method: 'GET',
      url: `/api/admin/skill-prompts/${skillId}/versions?actor_id=pa&roles=platform_admin`,
    });
    expect(versions.statusCode).toBe(200);
    const versionRows = versions.json() as Array<Record<string, unknown>>;
    expect(versionRows.map((row) => row.version)).toEqual(['v0.2', 'v0.1']);
    expect(versionRows[0]).not.toHaveProperty('template');

    const detail = await app.inject({
      method: 'GET',
      url: `/api/admin/skill-prompts/${skillId}/versions/v0.1?actor_id=pa&roles=platform_admin`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      skill_id: skillId,
      version: 'v0.1',
      template: 'T1 {{x}}',
      variables: { x: 'string' },
    });

    const missingDetail = await app.inject({
      method: 'GET',
      url: `/api/admin/skill-prompts/${skillId}/versions/v9.9?actor_id=pa&roles=platform_admin`,
    });
    expect(missingDetail.statusCode).toBe(404);
    expect(missingDetail.json()).toEqual({ detail: 'prompt version not found' });
  });

  it('requires a verified platform_admin staff token when gate is on and audits the staff actor', async () => {
    const readNoToken = await app.inject({ method: 'GET', url: '/api/admin/skill-prompts' });
    expect(readNoToken.statusCode).toBe(422);

    const readNoTokenWithActor = await gateApp.inject({
      method: 'GET',
      url: '/api/admin/skill-prompts?actor_id=someone&roles=platform_admin',
    });
    expect(readNoTokenWithActor.statusCode).toBe(401);

    const publishNoToken = await gateApp.inject({
      method: 'POST',
      url: `/api/admin/skill-prompts/${skillId}/versions`,
      payload: {
        template: 'T3',
        actor: { id: 'spoof', roles: ['platform_admin'] },
      },
    });
    expect(publishNoToken.statusCode).toBe(401);

    const publishWithToken = await gateApp.inject({
      method: 'POST',
      url: `/api/admin/skill-prompts/${skillId}/versions`,
      headers: { authorization: `Bearer ${staffToken}` },
      payload: {
        template: 'T3 {{y}}',
        variables: { y: 'number' },
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(publishWithToken.statusCode).toBe(201);
    expect(publishWithToken.json()).toMatchObject({
      version: 'v0.3',
      created_by: staffId,
    });

    const readWithToken = await gateApp.inject({
      method: 'GET',
      url: '/api/admin/skill-prompts?actor_id=spoof&roles=operations',
      headers: { authorization: `Bearer ${staffToken}` },
    });
    expect(readWithToken.statusCode).toBe(200);

    const audit = await pool.query<{ actor_id: string; detail: Record<string, unknown> }>(
      `SELECT actor_id, detail FROM audit_logs
        WHERE created_at >= $1 AND entity_id = $2 AND action = 'skill_prompt.publish'
        ORDER BY created_at DESC`,
      [auditStartedAt, skillId],
    );
    expect(audit.rows.length).toBe(3);
    expect(audit.rows[0]).toMatchObject({
      actor_id: staffId,
      detail: {
        version: 'v0.3',
        change_note: null,
        _actor_via: 'staff_token',
      },
    });
  });
});
