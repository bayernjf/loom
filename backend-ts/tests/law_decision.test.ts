import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('law review decision', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-lawt-${suffix}`;
  const reviewId = randomUUID();
  const todoId = randomUUID();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO law_reviews (law_review_id, tenant_id, product_space_id, pws_id, domain)
       VALUES ($1, $2, $3, $4, 'medical')`,
      [reviewId, tenantId, `zz-ps-${suffix}`, `zz-pws-${suffix}`],
    );
    await pool.query(
      `INSERT INTO ops_todos (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
                              assignee_role, detail, due_at)
       VALUES ($1, $2, 'law_review', 'law_review', $3, 'open', 'internal_compliance', '{}'::jsonb, now())`,
      [todoId, tenantId, reviewId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM law_reviews WHERE law_review_id = $1', [reviewId]);
    await pool.end();
  });

  it('decides a pending law review and resolves its todo', async () => {
    const post = (payload: Record<string, unknown>) => app.inject({
      method: 'POST', url: `/api/law-reviews/${reviewId}/decision`, payload,
    });
    const forbidden = await post({ approved: true, actor: { id: 'ops', roles: ['operations'] } });
    expect(forbidden.statusCode).toBe(403);
    const ok = await post({
      approved: true, conclusion: 'clear', actor: { id: 'lawyer', roles: ['internal_compliance'] },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      law_review_id: reviewId, status: 'approved', conclusion: 'clear', decided_by: 'lawyer',
    });
    const todo = await pool.query<{ status: string; resolution: string }>(
      'SELECT status, resolution FROM ops_todos WHERE todo_id = $1', [todoId],
    );
    expect(todo.rows[0]).toEqual({ status: 'resolved', resolution: 'approved' });
    const again = await post({ approved: false, actor: { id: 'lawyer', roles: ['internal_compliance'] } });
    expect(again.statusCode).toBe(409);
    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = $1`, [reviewId],
    );
    expect(audit.rows[0]?.action).toBe('ccr.law_review_decision');
  });
});
