import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('intake profile and target language writes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-iw-${suffix}`;
  const intakeId = `zz-iw-int-${suffix}`;
  const spaceId = `zz-iw-ps-${suffix}`;
  const clientSecret = `loom_client_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${clientSecret}` };
  const langCode = `z${suffix}`;
  const clientTokenId = randomUUID();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO client_access_tokens (token_id, tenant_id, client_name, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz-intake-writer', $3, $4, 'active')`,
      [clientTokenId, tenantId, hashKey(clientSecret), clientSecret.slice(0, 12)],
    );
    await pool.query(
      `INSERT INTO content_languages (code, name, markets, status) VALUES ($1, 'ZZ Lang', '[]'::jsonb, 'active')`,
      [langCode],
    );
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'draft', '{"product_name":"Old"}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot)
       VALUES ($1, $2, $3, 'intake', '{}'::jsonb)`,
      [spaceId, tenantId, intakeId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [spaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM content_languages WHERE code = $1', [langCode]);
    await pool.query('DELETE FROM client_access_tokens WHERE token_id = $1', [clientTokenId]);
    await pool.end();
  });

  it('merges profile patches while editable and rejects after submission', async () => {
    const patched = await app.inject({
      method: 'PATCH', url: `/api/intakes/${intakeId}/profile`, headers,
      payload: { profile: { product_name: 'New', audience: 'kids' }, actor: { id: 'c', roles: ['client'] } },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toEqual(expect.objectContaining({
      intake_id: intakeId, status: 'draft',
      profile: { product_name: 'New', audience: 'kids' },
    }));
    const audit = await pool.query<{ actor_roles: unknown }>(
      `SELECT actor_roles FROM audit_logs WHERE entity_id = $1 AND action = 'intake.profile_update'`, [intakeId],
    );
    expect(audit.rows[0]?.actor_roles).toBeNull();

    const missing = await app.inject({
      method: 'PATCH', url: '/api/intakes/zz-missing/profile', headers,
      payload: { profile: {}, actor: { id: 'c', roles: ['client'] } },
    });
    expect(missing.statusCode).toBe(404);

    await pool.query(`UPDATE product_intake_applications SET status = 'submitted' WHERE intake_id = $1`, [intakeId]);
    const locked = await app.inject({
      method: 'PATCH', url: `/api/intakes/${intakeId}/profile`, headers,
      payload: { profile: { product_name: 'Blocked' }, actor: { id: 'c', roles: ['client'] } },
    });
    expect(locked.statusCode).toBe(409);
    expect(locked.json()).toEqual({ detail: 'profile is not editable in state submitted' });
  });

  it('validates and stores target languages with tenant scoping', async () => {
    const url = `/api/intakes/${intakeId}/target-languages?tenant_id=${tenantId}`;
    const dup = await app.inject({
      method: 'PATCH', url, headers,
      payload: { languages: [langCode, langCode], actor: { id: 'c', roles: ['client'] } },
    });
    expect(dup.statusCode).toBe(422);
    expect(dup.json()).toEqual({ detail: 'target languages must be unique' });

    const unknown = await app.inject({
      method: 'PATCH', url, headers,
      payload: { languages: ['zz-unknown'], actor: { id: 'c', roles: ['client'] } },
    });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json()).toEqual({ detail: 'unknown/inactive language codes: zz-unknown' });

    const ok = await app.inject({
      method: 'PATCH', url, headers,
      payload: { languages: [langCode], actor: { id: 'c', roles: ['client'] } },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual(expect.objectContaining({
      product_space_id: spaceId, target_languages: [langCode],
    }));

    const cleared = await app.inject({
      method: 'PATCH', url, headers,
      payload: { languages: [], actor: { id: 'c', roles: ['client'] } },
    });
    expect(cleared.statusCode).toBe(200);
    expect((cleared.json() as { target_languages: unknown }).target_languages).toBeNull();

    const wrongTenant = await app.inject({
      method: 'PATCH', url: `/api/intakes/${intakeId}/target-languages?tenant_id=other`,
      headers, payload: { languages: [langCode], actor: { id: 'c', roles: ['client'] } },
    });
    expect(wrongTenant.statusCode).toBe(401);
  });
});
