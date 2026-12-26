import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('A2A JSON-RPC tasks route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const keyId = randomUUID();
  const secret = `loom_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${secret}` };
  const taskIds: string[] = [];
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO agent_api_keys (key_id, name, key_hash, key_prefix, status)
       VALUES ($1, 'a2a-zeus-test', $2, $3, 'active')`,
      [keyId, hashKey(secret), secret.slice(0, 12)],
    );
  });

  afterAll(async () => {
    if (taskIds.length) await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [taskIds]);
    await pool.query('DELETE FROM agent_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  it('authenticates agent key, executes plan tasks, streams SSE and audits tasks', async () => {
    const unauth = await app.inject({ method: 'POST', url: '/api/a2a/tasks', payload: {} });
    expect(unauth.statusCode).toBe(401);

    const invalid = await app.inject({ method: 'POST', url: '/api/a2a/tasks', headers, payload: { id: 1, jsonrpc: '1.0' } });
    expect(invalid.statusCode).toBe(200);
    expect(invalid.json()).toMatchObject({ id: 1, error: { code: -32600 } });

    const missingSkill = await app.inject({
      method: 'POST', url: '/api/a2a/tasks', headers,
      payload: { jsonrpc: '2.0', id: 2, method: 'tasks/send', params: { message: { role: 'user', parts: [{ kind: 'text', text: 'hi' }] } } },
    });
    expect(missingSkill.json()).toMatchObject({ id: 2, error: { code: -32602, message: 'no skill found in message; include a data part with a skill field' } });

    const sent = await app.inject({
      method: 'POST', url: '/api/a2a/tasks', headers,
      payload: {
        jsonrpc: '2.0', id: 3, method: 'tasks/send',
        params: { message: {
          role: 'user',
          metadata: { 'x-zeus-runId': 'run-1' },
          parts: [{ kind: 'data', data: { skill: 'generate-content', tenant_id: 't1', product_id: 'p1' } }],
        } },
      },
    });
    expect(sent.statusCode).toBe(200);
    const task = sent.json().result;
    taskIds.push(task.id);
    expect(task).toMatchObject({
      kind: 'task', status: { state: 'completed' }, metadata: { 'x-zeus-runId': 'run-1' },
    });
    expect(task.artifacts[0].name).toBe('generate-content-plan');
    expect(task.artifacts[0].parts[1].text).toContain('1. 定位租户与产品的 ContentSpace');
    expect(task.artifacts[0]['x-zeus-report'].cost.llmTokens).toBe(0);

    const got = await app.inject({
      method: 'POST', url: '/api/a2a/tasks', headers,
      payload: { jsonrpc: '2.0', id: 4, method: 'tasks/get', params: { id: task.id } },
    });
    expect(got.json().result).toMatchObject({ id: task.id, status: { state: 'completed' } });

    const cancel = await app.inject({
      method: 'POST', url: '/api/a2a/tasks', headers,
      payload: { jsonrpc: '2.0', id: 5, method: 'tasks/cancel', params: { id: task.id } },
    });
    expect(cancel.json()).toMatchObject({ id: 5, error: { code: -32002 } });

    const notFound = await app.inject({
      method: 'POST', url: '/api/a2a/tasks', headers,
      payload: { jsonrpc: '2.0', id: 6, method: 'tasks/get', params: { id: randomUUID() } },
    });
    expect(notFound.json()).toMatchObject({ id: 6, error: { code: -32001 } });

    const inputRequired = await app.inject({
      method: 'POST', url: '/api/a2a/tasks', headers,
      payload: { jsonrpc: '2.0', id: 7, method: 'tasks/send', params: { message: { role: 'user', parts: [{ kind: 'data', data: { skill: 'effect-backfill', tenant_id: 't1' } }] } } },
    });
    taskIds.push(inputRequired.json().result.id);
    expect(inputRequired.json().result.status.state).toBe('input-required');

    const failed = await app.inject({
      method: 'POST', url: '/api/a2a/tasks', headers,
      payload: { jsonrpc: '2.0', id: 8, method: 'tasks/send', params: { message: { role: 'user', parts: [{ kind: 'data', data: { skill: 'unknown-skill' } }] } } },
    });
    taskIds.push(failed.json().result.id);
    expect(failed.json().result.status.state).toBe('failed');

    const stream = await app.inject({
      method: 'POST', url: '/api/a2a/tasks', headers,
      payload: {
        jsonrpc: '2.0', id: 9, method: 'tasks/sendSubscribe',
        params: { message: {
          role: 'user',
          parts: [{ kind: 'data', data: { skill: 'compliance-check', tenant_id: 't1', content_id: 'c1' } }],
        } },
      },
    });
    expect(stream.statusCode).toBe(200);
    expect(stream.headers['content-type']).toContain('text/event-stream');
    const frames = stream.body.trim().split('\n\n');
    expect(frames.length).toBe(5);
    const first = JSON.parse(frames[0]!.slice(6));
    expect(first).toMatchObject({ jsonrpc: '2.0', id: 9, result: { kind: 'status-update', status: { state: 'submitted' } } });
    const final = JSON.parse(frames[4]!.slice(6));
    taskIds.push(final.result.id);
    expect(final.result.status.state).toBe('completed');

    const audits = await pool.query<{ entity_id: string; action: string; tenant_id: string; actor_id: string; detail: Record<string, unknown> }>(
      'SELECT entity_id, action, tenant_id, actor_id, detail FROM audit_logs WHERE entity_id = ANY($1)',
      [taskIds],
    );
    expect(audits.rows.length).toBe(taskIds.length + 1);
    expect(audits.rows.every((r) => r.action === 'a2a.task' && r.tenant_id === '_platform' && r.actor_id === keyId)).toBe(true);
  });
});
