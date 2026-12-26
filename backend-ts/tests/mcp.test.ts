import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('MCP HTTP endpoint', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const keyId = randomUUID();
  const secret = `loom_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${secret}` };
  const revokedKeyId = randomUUID();
  const revokedSecret = `loom_${randomBytes(24).toString('base64url')}`;
  let closedApp: FastifyInstance;
  let openApp: FastifyInstance;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO agent_api_keys (key_id, name, key_hash, key_prefix, status)
       VALUES ($1, 'mcp-agent', $2, $3, 'active'),
              ($4, 'mcp-revoked', $5, $6, 'revoked')`,
      [
        keyId,
        hashKey(secret),
        secret.slice(0, 12),
        revokedKeyId,
        hashKey(revokedSecret),
        revokedSecret.slice(0, 12),
      ],
    );
    closedApp = buildApp({ pool, staffAuthEnabled: false, mcpEnabled: false });
    openApp = buildApp({ pool, staffAuthEnabled: false, mcpEnabled: true });
    await closedApp.ready();
    await openApp.ready();
  });

  afterAll(async () => {
    await closedApp?.close();
    await openApp?.close();
    await pool.query('DELETE FROM audit_logs WHERE action = $1 AND actor_id = $2', [
      'mcp.request',
      keyId,
    ]);
    await pool.query('DELETE FROM agent_api_keys WHERE key_id = ANY($1)', [[keyId, revokedKeyId]]);
    await pool.end();
  });

  it('returns 404 when the gate is off and requires an agent key before the gate', async () => {
    const closed = await closedApp.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    expect(closed.statusCode).toBe(404);
    expect(String((closed.json() as { error: { message: string } }).error.message)).toContain(
      'disabled',
    );

    const missing = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    });
    expect(missing.statusCode).toBe(401);
    expect(missing.json()).toEqual({ detail: 'invalid or revoked agent API key' });

    const revoked = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${revokedSecret}` },
      payload: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
    });
    expect(revoked.statusCode).toBe(401);
  });

  it('lists the three plan tools and reports discovery details', async () => {
    const listed = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: { jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} },
    });
    expect(listed.statusCode).toBe(200);
    const listResult = (listed.json() as { result: Record<string, unknown> }).result;
    expect(listResult.resultType).toBe('complete');
    expect(listResult.cacheScope).toBe('private');
    expect((listResult.tools as Array<{ name: string }>).map((tool) => tool.name)).toEqual([
      'loom_plan_generate_content',
      'loom_plan_compliance_check',
      'loom_plan_effect_backfill',
    ]);

    const discover = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: { jsonrpc: '2.0', id: 11, method: 'server/discover', params: {} },
    });
    const discovered = (discover.json() as { result: Record<string, unknown> }).result;
    expect(discovered.supportedVersions).toEqual(['2026-07-28']);
    expect(discovered.capabilities).toEqual({ tools: { listChanged: false } });
    expect(String(discovered.instructions)).toContain('plan');

    const ping = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: { jsonrpc: '2.0', id: 12, method: 'ping', params: {} },
    });
    expect((ping.json() as { error: { code: number; message: string } }).error).toMatchObject({
      code: -32601,
    });
    expect((ping.json() as { error: { message: string } }).error.message).toContain('ping');

    const initialize = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: { jsonrpc: '2.0', id: 13, method: 'initialize', params: {} },
    });
    expect((initialize.json() as { error: { code: number } }).error.code).toBe(-32601);

    const unsupported = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: {
        jsonrpc: '2.0',
        id: 14,
        method: 'tools/list',
        params: { _meta: { protocolVersion: '1999-01-01' } },
      },
    });
    expect((unsupported.json() as { error: { code: number } }).error.code).toBe(-32022);
  });

  it('calls tools, returns plans and audits successful, input_required and unknown calls', async () => {
    const ok = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: {
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: {
          name: 'loom_plan_compliance_check',
          arguments: { tenant_id: 't1', content_id: 'c1' },
        },
      },
    });
    expect(ok.statusCode).toBe(200);
    const okResult = (ok.json() as { result: Record<string, unknown> }).result;
    expect(okResult.resultType).toBe('complete');
    expect(okResult.isError).toBe(false);
    expect(okResult.structuredContent).toMatchObject({ name: 'compliance-check-plan' });

    const missingParam = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: { name: 'loom_plan_compliance_check', arguments: { tenant_id: 't1' } },
      },
    });
    const missingResult = (missingParam.json() as { result: Record<string, unknown> }).result;
    expect(missingResult).toMatchObject({
      resultType: 'input_required',
      inputRequests: [{ name: 'content_id', required: true }],
      isError: false,
    });

    const unknown = await openApp.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: { name: 'loom_fcw_assemble', arguments: {} },
      },
    });
    const unknownResult = (unknown.json() as { result: Record<string, unknown> }).result;
    expect(unknownResult).toMatchObject({ resultType: 'complete', isError: true });

    const audits = await pool.query<{
      tenant_id: string;
      actor_id: string;
      detail: Record<string, unknown>;
    }>(
      `SELECT tenant_id, actor_id, detail FROM audit_logs
        WHERE action = 'mcp.request' AND actor_id = $1 AND entity_id = ANY($2)
        ORDER BY created_at, id`,
      [keyId, ['20', '21', '22']],
    );
    expect(audits.rows).toHaveLength(3);
    expect(audits.rows[0]).toMatchObject({
      tenant_id: '_platform',
      actor_id: keyId,
      detail: {
        method: 'tools/call',
        tool: 'loom_plan_compliance_check',
        result_type: 'complete',
        error_code: null,
      },
    });
    expect(new Set(audits.rows.map((row) => row.detail.result_type))).toEqual(
      new Set(['complete', 'input_required']),
    );
  });
});
