import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('Loom L1 admin key routes (real PG16 + staff token gate)', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = `${Date.now()}-${randomBytes(4).toString('hex')}`;
  const staffId = randomUUID();
  const opsStaffId = randomUUID();
  const adminKeyId = randomUUID();
  const opsKeyId = randomUUID();
  const adminToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const tenantId = randomUUID();
  const createdAgentIds: string[] = [];
  const createdClientIds: string[] = [];
  let app: FastifyInstance;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'L1 Routes Admin', '["platform_admin"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'L1 Routes Ops', '["operations"]'::jsonb, $7, $8, 'active')`,
      [
        adminKeyId,
        staffId,
        hashKey(adminToken),
        adminToken.slice(0, 12),
        opsKeyId,
        opsStaffId,
        hashKey(opsToken),
        opsToken.slice(0, 12),
      ],
    );
    app = buildApp({ pool, staffAuthEnabled: true, redis: null });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    for (const id of [...createdAgentIds, ...createdClientIds]) {
      await pool.query('DELETE FROM audit_logs WHERE entity_id = $1', [id]);
    }
    if (createdAgentIds.length) {
      await pool.query('DELETE FROM agent_api_keys WHERE key_id = ANY($1)', [createdAgentIds]);
    }
    if (createdClientIds.length) {
      await pool.query('DELETE FROM client_access_tokens WHERE token_id = ANY($1)', [createdClientIds]);
    }
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[adminKeyId, opsKeyId]]);
    await pool.end();
  });

  it('issues/lists/revokes agent keys and rejects non-platform-admin', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/admin/agent-keys' });
    expect(unauth.statusCode).toBe(401);

    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/admin/agent-keys',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { name: 'viewer-attempt', actor: { id: 'ignored', roles: ['operations'] } },
    });
    expect(forbidden.statusCode).toBe(403);

    const issue = await app.inject({
      method: 'POST',
      url: '/api/admin/agent-keys',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { name: `L1 route agent ${suffix}`, actor: { id: 'ignored', roles: [] } },
    });
    expect(issue.statusCode).toBe(201);
    const issued = issue.json() as Record<string, unknown>;
    createdAgentIds.push(issued.key_id as string);
    expect(issued.secret).toMatch(/^loom_/);
    expect(issued.status).toBe('active');

    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/agent-keys',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(list.statusCode).toBe(200);
    expect((list.json() as Array<Record<string, unknown>>).some((row) => row.key_id === issued.key_id)).toBe(true);

    const revoke = await app.inject({
      method: 'POST',
      url: `/api/admin/agent-keys/${issued.key_id as string}/revoke`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { actor: { id: 'ignored', roles: [] } },
    });
    expect(revoke.statusCode).toBe(200);
    expect(revoke.json()).toMatchObject({ key_id: issued.key_id, status: 'revoked' });

    const missing = await app.inject({
      method: 'POST',
      url: `/api/admin/agent-keys/${randomUUID()}/revoke`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { actor: { id: 'ignored', roles: [] } },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('issues/lists/revokes tenant client keys with operations role', async () => {
    const issue = await app.inject({
      method: 'POST',
      url: '/api/admin/client-keys',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        tenant_id: tenantId,
        client_name: `L1 client ${suffix}`,
        actor: { id: 'ignored', roles: [] },
      },
    });
    expect(issue.statusCode).toBe(201);
    const issued = issue.json() as Record<string, unknown>;
    createdClientIds.push(issued.token_id as string);
    expect(issued.secret).toMatch(/^loom_client_/);
    expect(issued.tenant_id).toBe(tenantId);

    const list = await app.inject({
      method: 'GET',
      url: `/api/admin/client-keys?tenant_id=${tenantId}&actor_id=${opsStaffId}&roles=operations`,
      headers: { authorization: `Bearer ${opsToken}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([
      expect.objectContaining({ token_id: issued.token_id, tenant_id: tenantId }),
    ]);

    const revoke = await app.inject({
      method: 'POST',
      url: `/api/admin/client-keys/${issued.token_id as string}/revoke`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { actor: { id: 'ignored', roles: [] } },
    });
    expect(revoke.statusCode).toBe(200);
    expect(revoke.json()).toMatchObject({ token_id: issued.token_id, status: 'revoked' });
  });
});
