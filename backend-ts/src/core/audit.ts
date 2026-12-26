import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

export type CredentialVia = 'staff_token' | 'agent_key' | 'client_key' | 'declared';

export interface AuditInput {
  tenantId: string;
  actorId: string | null;
  actorRoles: string[] | null;
  action: string;
  entityType: string;
  entityId: string;
  detail?: Record<string, unknown>;
  via: CredentialVia;
}

export async function appendAudit(client: PoolClient, input: AuditInput): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs
       (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::jsonb, now())`,
    [
      randomUUID(),
      input.tenantId,
      input.actorId,
      input.actorRoles === null ? null : JSON.stringify(input.actorRoles),
      input.action,
      input.entityType,
      input.entityId,
      JSON.stringify({ ...(input.detail ?? {}), _actor_via: input.via }),
    ],
  );
}
