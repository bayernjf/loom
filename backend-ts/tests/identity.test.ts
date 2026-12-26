import { randomBytes } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config.js';
import {
  issueAgentKey,
  revokeAgentKey,
  verifyAgentKey,
} from '../src/core/api_keys.js';
import {
  issueClientKey,
  revokeClientKey,
  verifyClientKey,
} from '../src/core/client_auth.js';
import { OPERATIONS, PLATFORM_ADMIN, WHITELIST_OWNER } from '../src/core/rbac.js';

describe('L1 identity services (agent keys + client tokens, real PG16)', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = `${Date.now()}-${randomBytes(4).toString('hex')}`;
  const tenantId = `l1-tenant-${suffix}`;
  const issuer = { id: `l1-staff-${suffix}`, roles: [PLATFORM_ADMIN] };
  const opsIssuer = { id: `l1-ops-${suffix}`, roles: [OPERATIONS] };
  let agentKeyId = '';
  let clientTokenId = '';

  beforeAll(async () => {
    await pool.query('SELECT 1');
  });

  afterAll(async () => {
    for (const id of [agentKeyId, clientTokenId].filter(Boolean)) {
      await pool.query('DELETE FROM audit_logs WHERE entity_id = $1', [id]);
    }
    if (agentKeyId) await pool.query('DELETE FROM agent_api_keys WHERE key_id = $1', [agentKeyId]);
    if (clientTokenId) {
      await pool.query('DELETE FROM client_access_tokens WHERE token_id = $1', [clientTokenId]);
    }
    await pool.end();
  });

  it('issues, verifies, and revokes an agent key with audit', async () => {
    const issued = await issueAgentKey(pool, `L1 Agent ${suffix}`, issuer, 'staff_token');
    agentKeyId = issued.row.key_id;
    expect(issued.secret.startsWith('loom_')).toBe(true);
    expect(issued.secret.startsWith('loom_staff_')).toBe(false);
    expect(issued.row.status).toBe('active');

    const verified = await verifyAgentKey(pool, issued.secret);
    expect(verified).toEqual({ keyId: agentKeyId, name: `L1 Agent ${suffix}` });

    const audit = await pool.query(
      'SELECT action, actor_id, detail FROM audit_logs WHERE entity_id = $1',
      [agentKeyId],
    );
    expect(audit.rows[0]).toMatchObject({
      action: 'agent_api_key.issue',
      actor_id: issuer.id,
    });
    expect(audit.rows[0]?.detail).toMatchObject({ _actor_via: 'staff_token' });

    await revokeAgentKey(pool, agentKeyId, issuer, 'staff_token');
    expect(await verifyAgentKey(pool, issued.secret)).toBeNull();
  });

  it('rejects a non-platform-admin agent key issuer', async () => {
    await expect(
      issueAgentKey(pool, `forbidden-${suffix}`, { id: 'ops', roles: [OPERATIONS] }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('issues, tenant-scopes, verifies, and revokes a client token with audit', async () => {
    const issued = await issueClientKey(
      pool,
      { tenantId, clientName: `L1 Client ${suffix}` },
      opsIssuer,
      'staff_token',
    );
    clientTokenId = issued.row.token_id;
    expect(issued.secret.startsWith('loom_client_')).toBe(true);

    const ok = await verifyClientKey(pool, issued.secret, tenantId);
    expect(ok).toMatchObject({
      tokenId: clientTokenId,
      tenantId,
      clientName: `L1 Client ${suffix}`,
      actor: { id: `L1 Client ${suffix}`, roles: [WHITELIST_OWNER] },
    });
    expect(await verifyClientKey(pool, issued.secret, `${tenantId}-other`)).toBeNull();
    expect(await verifyClientKey(pool, issued.secret)).toMatchObject({ tokenId: clientTokenId });

    const audit = await pool.query(
      'SELECT tenant_id, action, actor_id, detail FROM audit_logs WHERE entity_id = $1',
      [clientTokenId],
    );
    expect(audit.rows[0]).toMatchObject({
      tenant_id: tenantId,
      action: 'client_access_token.issue',
      actor_id: opsIssuer.id,
    });
    expect(audit.rows[0]?.detail).toMatchObject({ _actor_via: 'staff_token' });

    await revokeClientKey(pool, clientTokenId, opsIssuer, 'staff_token');
    expect(await verifyClientKey(pool, issued.secret, tenantId)).toBeNull();
  });
});
