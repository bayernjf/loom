import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('ops todo sweep route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const dueTodoId = randomUUID();
  const futureTodoId = randomUUID();
  const tenantId = `zz-t-${suffix}`;
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO ops_todos
         (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
          assignee_role, due_at)
       VALUES ($1, $3, 'ops_assist', 'intake', 'entity-due', 'open', 'operations', '2026-12-20T00:00:00Z'),
              ($2, $3, 'ops_assist', 'intake', 'entity-future', 'open', 'operations', '2099-01-01T00:00:00Z')`,
      [dueTodoId, futureTodoId, tenantId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    const ids = [dueTodoId, futureTodoId];
    await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [ids]);
    await pool.query('DELETE FROM ops_todos WHERE todo_id = ANY($1)', [ids]);
    await pool.end();
  });

  it('escalates only due open todos and writes escalation audit', async () => {
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/admin/ops-todos/sweep',
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(forbidden.statusCode).toBe(403);

    const badBody = await app.inject({
      method: 'POST',
      url: '/api/admin/ops-todos/sweep',
      payload: {},
    });
    expect(badBody.statusCode).toBe(422);

    const result = await app.inject({
      method: 'POST',
      url: '/api/admin/ops-todos/sweep',
      payload: { actor: { id: 'pa', roles: ['platform_admin'] } },
    });
    expect(result.statusCode).toBe(200);
    expect((result.json() as { escalated: number }).escalated).toBeGreaterThanOrEqual(1);

    const rows = await pool.query<{ todo_id: string; status: string; escalated_at: Date | null }>(
      'SELECT todo_id, status, escalated_at FROM ops_todos WHERE todo_id = ANY($1)',
      [[dueTodoId, futureTodoId]],
    );
    const byId = new Map(rows.rows.map((row) => [row.todo_id, row]));
    expect(byId.get(dueTodoId)?.status).toBe('escalated');
    expect(byId.get(dueTodoId)?.escalated_at).not.toBeNull();
    expect(byId.get(futureTodoId)?.status).toBe('open');

    const audits = await pool.query<{ action: string; actor_id: string | null; detail: unknown }>(
      'SELECT action, actor_id, detail FROM audit_logs WHERE entity_id = $1',
      [dueTodoId],
    );
    expect(audits.rows).toContainEqual({
      action: 'c1.todo_escalated',
      actor_id: null,
      detail: { todo_type: 'ops_assist', _actor_via: 'declared' },
    });

    const second = await app.inject({
      method: 'POST',
      url: '/api/admin/ops-todos/sweep',
      payload: { actor: { id: 'pa', roles: ['platform_admin'] } },
    });
    expect(second.json()).toEqual({ escalated: 0 });
  });
});
