import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface CpLawDomainView {
  domain_id: string;
  code: string;
  name: string;
  status: string;
}

interface DomainRow {
  domain_id: string;
  code: string;
  name: string;
  status: string;
}

function toView(row: DomainRow): CpLawDomainView {
  return {
    domain_id: row.domain_id,
    code: row.code,
    name: row.name,
    status: row.status,
  };
}

function assertCompliance(actor: Actor): void {
  if (!actor.roles.includes('internal_compliance')) {
    throw new AppError(403, 'requires internal_compliance role');
  }
}

export async function listCpLawDomains(
  pool: Pool,
  status: string | null,
): Promise<CpLawDomainView[]> {
  const params: unknown[] = [];
  let where = '';
  if (status !== null) {
    params.push(status);
    where = 'WHERE status = $1';
  }
  const result = await pool.query<DomainRow>(
    `SELECT domain_id, code, name, status
       FROM cp_law_sensitive_domains
       ${where}
      ORDER BY code`,
    params,
  );
  return result.rows.map(toView);
}

export async function createCpLawDomain(
  pool: Pool,
  input: { code: string; name: string },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<CpLawDomainView> {
  assertCompliance(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const taken = await client.query<{ domain_id: string }>(
      `SELECT domain_id FROM cp_law_sensitive_domains WHERE code = $1`,
      [input.code],
    );
    if (taken.rows.length > 0) {
      throw new AppError(409, `domain code exists: ${input.code}`);
    }
    const domainId = randomUUID();
    const inserted = await client.query<DomainRow>(
      `INSERT INTO cp_law_sensitive_domains
         (domain_id, code, name, status, created_by, created_at)
       VALUES ($1, $2, $3, 'active', $4, now())
       RETURNING domain_id, code, name, status`,
      [domainId, input.code, input.name, actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'cplaw.domain_create',
      entityType: 'cp_law_sensitive_domain',
      entityId: domainId,
      detail: { code: input.code },
      via,
    });
    await client.query('COMMIT');
    return toView(inserted.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateCpLawDomain(
  pool: Pool,
  domainId: string,
  input: { code: string; name: string },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<CpLawDomainView> {
  assertCompliance(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ domain_id: string }>(
      `SELECT domain_id FROM cp_law_sensitive_domains WHERE domain_id = $1`,
      [domainId],
    );
    if (existing.rows.length === 0) throw new AppError(404, 'domain not found');
    const updated = await client.query<DomainRow>(
      `UPDATE cp_law_sensitive_domains
          SET code = $2, name = $3, status = 'active'
        WHERE domain_id = $1
       RETURNING domain_id, code, name, status`,
      [domainId, input.code, input.name],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'cplaw.domain_update',
      entityType: 'cp_law_sensitive_domain',
      entityId: domainId,
      detail: { code: input.code },
      via,
    });
    await client.query('COMMIT');
    return toView(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archiveCpLawDomain(
  pool: Pool,
  domainId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ archived: string }> {
  assertCompliance(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ code: string }>(
      `SELECT code FROM cp_law_sensitive_domains WHERE domain_id = $1`,
      [domainId],
    );
    if (existing.rows.length === 0) throw new AppError(404, 'domain not found');
    await client.query(
      `UPDATE cp_law_sensitive_domains SET status = 'archived' WHERE domain_id = $1`,
      [domainId],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'cplaw.domain_archive',
      entityType: 'cp_law_sensitive_domain',
      entityId: domainId,
      detail: { code: existing.rows[0]!.code },
      via,
    });
    await client.query('COMMIT');
    return { archived: domainId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}