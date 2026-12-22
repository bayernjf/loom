import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface PlatformEventInput {
  platform: string;
  slot_id: string | null;
  event_type: string;
  severity: string;
  effective_start: string;
  effective_end: string | null;
  note: string | null;
}

export interface PlatformEventRow {
  event_id: string;
  platform: string;
  slot_id: string | null;
  event_type: string;
  severity: string;
  effective_start: string;
  effective_end: string | null;
  note: string | null;
  status: string;
}

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return new Date(value as string | Date).toISOString().replace(/\.000Z$/, '+00:00').replace(/Z$/, '+00:00');
}

function toEventView(row: Record<string, unknown>): PlatformEventRow {
  return {
    event_id: String(row.event_id),
    platform: String(row.platform),
    slot_id: (row.slot_id as string | null) ?? null,
    event_type: String(row.event_type),
    severity: String(row.severity),
    effective_start: iso(row.effective_start)!,
    effective_end: iso(row.effective_end),
    note: (row.note as string | null) ?? null,
    status: String(row.status),
  };
}

const EVENT_COLUMNS = `event_id, platform, slot_id, event_type, severity,
                       effective_start, effective_end, note, status`;

export async function listPlatformEvents(
  pool: Pool,
  filters: { platform: string | null; status: string | null },
): Promise<PlatformEventRow[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (filters.platform !== null) {
    params.push(filters.platform);
    where.push(`platform = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  const sql = `SELECT ${EVENT_COLUMNS} FROM platform_dynamic_events
               ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY effective_start DESC`;
  return (await pool.query(sql, params)).rows.map(toEventView);
}

function parsePeriod(item: PlatformEventInput): { start: Date; end: Date | null } {
  const start = new Date(item.effective_start);
  const end = item.effective_end === null ? null : new Date(item.effective_end);
  if (Number.isNaN(start.getTime())) throw new AppError(422, 'invalid effective_start');
  if (end !== null && Number.isNaN(end.getTime())) throw new AppError(422, 'invalid effective_end');
  if (end !== null && end.getTime() < start.getTime()) {
    throw new AppError(422, 'effective_end < effective_start');
  }
  return { start, end };
}

export async function createPlatformEvent(
  pool: Pool,
  item: PlatformEventInput,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<PlatformEventRow> {
  const { start, end } = parsePeriod(item);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const eventId = randomUUID();
    const inserted = await client.query(
      `INSERT INTO platform_dynamic_events
         (event_id, platform, slot_id, event_type, severity, effective_start, effective_end, note, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9)
       RETURNING ${EVENT_COLUMNS}`,
      [eventId, item.platform, item.slot_id, item.event_type, item.severity, start, end, item.note, actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'signal.event.created',
      entityType: 'platform_dynamic_event',
      entityId: eventId,
      detail: {
        platform: item.platform,
        slot_id: item.slot_id,
        event_type: item.event_type,
        severity: item.severity,
      },
      via,
    });
    await client.query('COMMIT');
    return toEventView(inserted.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updatePlatformEvent(
  pool: Pool,
  eventId: string,
  item: PlatformEventInput,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<PlatformEventRow> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(`SELECT 1 FROM platform_dynamic_events WHERE event_id = $1`, [eventId]);
    if (found.rowCount === 0) throw new AppError(404, `event not found: ${eventId}`);
    const { start, end } = parsePeriod(item);
    const updated = await client.query(
      `UPDATE platform_dynamic_events
          SET platform = $2, slot_id = $3, event_type = $4, severity = $5,
              effective_start = $6, effective_end = $7, note = $8, updated_at = now()
        WHERE event_id = $1
        RETURNING ${EVENT_COLUMNS}`,
      [eventId, item.platform, item.slot_id, item.event_type, item.severity, start, end, item.note],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'signal.event.updated',
      entityType: 'platform_dynamic_event',
      entityId: eventId,
      detail: { event_type: item.event_type, severity: item.severity },
      via,
    });
    await client.query('COMMIT');
    return toEventView(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archivePlatformEvent(
  pool: Pool,
  eventId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT event_type, severity FROM platform_dynamic_events WHERE event_id = $1`,
      [eventId],
    );
    if (found.rowCount === 0) throw new AppError(404, `event not found: ${eventId}`);
    await client.query(
      `UPDATE platform_dynamic_events SET status = 'archived', updated_at = now() WHERE event_id = $1`,
      [eventId],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'signal.event.archived',
      entityType: 'platform_dynamic_event',
      entityId: eventId,
      detail: {
        event_type: String(found.rows[0]!.event_type),
        severity: String(found.rows[0]!.severity),
      },
      via,
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
