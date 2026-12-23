import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import { PLATFORM_ADMIN, requireAnyRole, type ActorLike } from './rbac.js';

const REVIEW_TODO_TYPES = new Set([
  'review_pwc_combo',
  'review_field_plan',
  'review_c1_recognition',
  'review_atom_batch',
  'review_c7_layer4',
  'review_package_draft',
]);

const ESCALATION_ACTIONS: Record<string, string> = {
  ops_assist: 'c1.todo_escalated',
  pws_ready: 'pws.ready_todo_escalated',
  law_review: 'law_review.escalated',
  wordlist_rescan: 'wordlist.rescan_todo_escalated',
};

export async function sweepDueOpsTodos(pool: Pool, actor: ActorLike): Promise<number> {
  requireAnyRole(actor, PLATFORM_ADMIN);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const now = new Date();
    const result = await client.query<{ todo_id: string; tenant_id: string; todo_type: string }>(
      `SELECT todo_id, tenant_id, todo_type FROM ops_todos
        WHERE status = 'open' AND due_at <= $1
        ORDER BY todo_id
        FOR UPDATE`,
      [now],
    );
    for (const row of result.rows) {
      await client.query(
        `UPDATE ops_todos SET status = 'escalated', escalated_at = $2 WHERE todo_id = $1`,
        [row.todo_id, now],
      );
      const action =
        ESCALATION_ACTIONS[row.todo_type] ??
        (REVIEW_TODO_TYPES.has(row.todo_type)
          ? 'skill7.review_sla_escalated'
          : 'sla.todo_escalated');
      await appendAudit(client, {
        tenantId: row.tenant_id,
        actorId: null,
        actorRoles: null,
        action,
        entityType: 'ops_todo',
        entityId: row.todo_id,
        detail: { todo_type: row.todo_type },
        via: 'declared',
      });
    }
    await client.query('COMMIT');
    return result.rows.length;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
