import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import { getPwsReadiness } from './product_read.js';

export async function evaluatePwsReadiness(
  pool: Pool,
  productSpaceId: string,
  actor: { id: string; roles: string[] },
  via: CredentialVia,
) {
  const readiness = await getPwsReadiness(pool, productSpaceId);
  let todoId: string | null = null;
  if (readiness.all_green) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const ps = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM product_spaces WHERE product_space_id = $1`, [productSpaceId],
      );
      if (!ps.rows[0]) throw new AppError(404, 'product space not found');
      const existing = await client.query<{ todo_id: string }>(
        `SELECT todo_id FROM ops_todos
          WHERE tenant_id = $1 AND todo_type = 'pws_ready' AND entity_type = 'product_space'
            AND entity_id = $2 AND status IN ('open', 'escalated') LIMIT 1`,
        [ps.rows[0].tenant_id, productSpaceId],
      );
      if (existing.rows[0]) {
        todoId = existing.rows[0].todo_id;
      } else {
        todoId = randomUUID();
        const knob = await client.query<{ value: unknown }>(
          `SELECT value FROM config_items WHERE key = 'pws.ready_todo_due_days'`,
        );
        const days = Number(knob.rows[0]?.value ?? 7);
        await client.query(
          `INSERT INTO ops_todos
             (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
              detail, due_at)
           VALUES ($1, $2, 'pws_ready', 'product_space', $3, 'open', 'operations',
                   $4::jsonb, now() + ($5 || ' days')::interval)`,
          [todoId, ps.rows[0].tenant_id, productSpaceId,
            JSON.stringify({ summary: readiness.counts, proposed_by: actor.id }), days],
        );
        await appendAudit(client, {
          tenantId: ps.rows[0].tenant_id, actorId: actor.id, actorRoles: actor.roles, via,
          action: 'pws.readiness_todo', entityType: 'product_space', entityId: productSpaceId,
          detail: readiness.counts,
        });
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return { ...readiness, todo_id: todoId };
}
