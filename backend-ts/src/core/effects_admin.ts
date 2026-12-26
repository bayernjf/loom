import type { Pool, PoolClient } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface EffectRecordView {
  record_id: string;
  source: string;
  content_id: string;
  matched_content_id: string | null;
  tenant_id: string | null;
  platform_post_id: string;
  captured_at: Date | string;
  metrics: unknown;
  status: string;
  claimed_by: string | null;
  claimed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string | null;
}

export interface EffectClaimView {
  external_content_id: string;
  content_id: string;
  claimed_by: string;
  claimed_at: Date | string;
  updated_rows: number;
}

interface EffectRecordRow {
  record_id: string;
  source: string;
  external_content_id: string;
  matched_content_id: string | null;
  tenant_id: string | null;
  platform_post_id: string;
  captured_at: Date;
  metrics: unknown;
  status: string;
  claimed_by: string | null;
  claimed_at: Date | null;
  created_at: Date;
  updated_at: Date | null;
}

interface ClaimTargetRow {
  content_id: string;
  tenant_id: string;
  status: string;
}

const RECORD_COLUMNS = `record_id, source, external_content_id, matched_content_id, tenant_id,
  platform_post_id, captured_at, metrics, status, claimed_by, claimed_at, created_at, updated_at`;

function toEffectView(row: EffectRecordRow): EffectRecordView {
  return {
    record_id: row.record_id,
    source: row.source,
    content_id: row.external_content_id,
    matched_content_id: row.matched_content_id,
    tenant_id: row.tenant_id,
    platform_post_id: row.platform_post_id,
    captured_at: row.captured_at,
    metrics: row.metrics,
    status: row.status,
    claimed_by: row.claimed_by,
    claimed_at: row.claimed_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function assertOperations(actor: Actor): void {
  if (!actor.roles.includes('operations')) {
    throw new AppError(403, 'requires one of roles: operations');
  }
}

export async function listOrphanEffects(
  pool: Pool,
  options: { limit: number; offset: number },
): Promise<EffectRecordView[]> {
  const result = await pool.query<EffectRecordRow>(
    `SELECT ${RECORD_COLUMNS}
       FROM effect_records
      WHERE status = 'orphan'
      ORDER BY captured_at ASC, created_at ASC
      LIMIT $1 OFFSET $2`,
    [options.limit, options.offset],
  );
  return result.rows.map(toEffectView);
}

export async function listContentEffects(
  pool: Pool,
  contentId: string,
  options: { limit: number; offset: number },
): Promise<EffectRecordView[]> {
  const result = await pool.query<EffectRecordRow>(
    `SELECT ${RECORD_COLUMNS}
       FROM effect_records
      WHERE matched_content_id = $1
      ORDER BY captured_at ASC
      LIMIT $2 OFFSET $3`,
    [contentId, options.limit, options.offset],
  );
  return result.rows.map(toEffectView);
}

async function claimOne(
  client: PoolClient,
  input: { record_id: string; content_id: string },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<EffectClaimView> {
  const recordResult = await client.query<EffectRecordRow>(
    `SELECT ${RECORD_COLUMNS} FROM effect_records WHERE record_id = $1`,
    [input.record_id],
  );
  const record = recordResult.rows[0];
  if (!record) {
    throw new AppError(404, `effect record ${input.record_id} not found`);
  }
  if (record.status !== 'orphan') {
    throw new AppError(
      409,
      `effect record ${input.record_id} is not orphan (current ${record.status})`,
    );
  }
  const targetResult = await client.query<ClaimTargetRow>(
    `SELECT content_id, tenant_id, status FROM content_products WHERE content_id = $1`,
    [input.content_id],
  );
  const target = targetResult.rows[0];
  if (!target) {
    throw new AppError(404, `content ${input.content_id} not found`);
  }
  if (target.status === 'discarded') {
    throw new AppError(409, `content ${input.content_id} is discarded`);
  }
  const externalId = record.external_content_id;
  const now = new Date();
  const claimResult = await client.query<{ claimed_at: Date }>(
    `INSERT INTO effect_claims
       (external_content_id, content_id, claimed_by, claimed_at, updated_at)
     VALUES ($1, $2, $3, $4, NULL)
     ON CONFLICT (external_content_id) DO UPDATE
       SET content_id = EXCLUDED.content_id,
           claimed_by = EXCLUDED.claimed_by,
           claimed_at = EXCLUDED.claimed_at,
           updated_at = $4
     RETURNING claimed_at`,
    [externalId, target.content_id, actor.id, now],
  );
  const updated = await client.query<{ record_id: string }>(
    `UPDATE effect_records
        SET matched_content_id = $2,
            tenant_id = $3,
            status = 'matched',
            claimed_by = $4,
            claimed_at = $5,
            updated_at = $5
      WHERE external_content_id = $1
        AND (status = 'orphan' OR claimed_by IS NOT NULL)
      RETURNING record_id`,
    [externalId, target.content_id, target.tenant_id, actor.id, now],
  );
  const updatedRows = updated.rows.length;
  await appendAudit(client, {
    tenantId: '_platform',
    actorId: actor.id,
    actorRoles: actor.roles,
    action: 'effect.claimed',
    entityType: 'effect_claim',
    entityId: externalId,
    detail: {
      external_content_id: externalId,
      content_id: target.content_id,
      updated_rows: updatedRows,
    },
    via,
  });
  return {
    external_content_id: externalId,
    content_id: target.content_id,
    claimed_by: actor.id,
    claimed_at: claimResult.rows[0]?.claimed_at ?? now,
    updated_rows: updatedRows,
  };
}

export async function claimOrphanEffect(
  pool: Pool,
  input: { record_id: string; content_id: string },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<EffectClaimView> {
  assertOperations(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await claimOne(client, input, actor, via);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function claimOrphanEffectBatch(
  pool: Pool,
  items: Array<{ record_id: string; content_id: string }>,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ claimed: number; updated_rows: number }> {
  assertOperations(actor);
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (seen.has(item.record_id)) {
      throw new AppError(422, {
        index,
        field: 'record_id',
        message: 'duplicate record_id within batch',
      });
    }
    seen.add(item.record_id);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let totalUpdated = 0;
    for (const item of items) {
      const result = await claimOne(client, item, actor, via);
      totalUpdated += result.updated_rows;
    }
    await client.query('COMMIT');
    return { claimed: items.length, updated_rows: totalUpdated };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function unclaimOrphanEffect(
  pool: Pool,
  externalContentId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ external_content_id: string; reverted_rows: number }> {
  assertOperations(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const claim = await client.query<{ content_id: string }>(
      `SELECT content_id FROM effect_claims WHERE external_content_id = $1 FOR UPDATE`,
      [externalContentId],
    );
    if (claim.rows.length === 0) {
      throw new AppError(404, `effect claim ${externalContentId} not found`);
    }
    const oldContentId = claim.rows[0]!.content_id;
    await client.query('DELETE FROM effect_claims WHERE external_content_id = $1', [
      externalContentId,
    ]);
    const reverted = await client.query<{ record_id: string }>(
      `UPDATE effect_records
          SET matched_content_id = NULL,
              tenant_id = NULL,
              status = 'orphan',
              claimed_by = NULL,
              claimed_at = NULL,
              updated_at = now()
        WHERE external_content_id = $1 AND matched_content_id = $2
        RETURNING record_id`,
      [externalContentId, oldContentId],
    );
    const revertedRows = reverted.rows.length;
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'effect.claim_revoked',
      entityType: 'effect_claim',
      entityId: externalContentId,
      detail: {
        external_content_id: externalContentId,
        content_id: oldContentId,
        reverted_rows: revertedRows,
      },
      via,
    });
    await client.query('COMMIT');
    return { external_content_id: externalContentId, reverted_rows: revertedRows };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
