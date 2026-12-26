import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

const FIT_DIMS = ['traffic', 'safe', 'conv', 'load'] as const;

export interface SlotItem {
  platform: string;
  code: string;
  name: string;
  slot_type: string;
  chars_max: number | null;
  dur_min: number | null;
  dur_max: number | null;
  traffic: number;
  safe: number;
  conv: number;
  load: number;
  risk: string | null;
  gate: string;
  source_url: string | null;
}

export interface SlotAiCandidateItem {
  platform: string;
  code: string;
  name: string;
  slot_type: string;
  chars_max: number | null;
  dur_min: number | null;
  dur_max: number | null;
  risk: string | null;
  source_url: string | null;
}

export interface SlotView {
  slot_id: string;
  platform: string;
  code: string;
  name: string;
  slot_type: string;
  chars_max: number | null;
  dur_min: number | null;
  dur_max: number | null;
  traffic: number;
  safe: number;
  conv: number;
  load: number;
  score_source: string;
  risk: string | null;
  gate: string;
  source_url: string | null;
  status: string;
}

function rowToSlot(row: Record<string, unknown>): SlotView {
  return {
    slot_id: String(row.slot_id),
    platform: String(row.platform),
    code: String(row.code),
    name: String(row.name),
    slot_type: String(row.slot_type),
    chars_max: (row.chars_max as number | null) ?? null,
    dur_min: (row.dur_min as number | null) ?? null,
    dur_max: (row.dur_max as number | null) ?? null,
    traffic: Number(row.traffic),
    safe: Number(row.safe),
    conv: Number(row.conv),
    load: Number(row.load),
    score_source: String(row.score_source),
    risk: (row.risk as string | null) ?? null,
    gate: String(row.gate),
    source_url: (row.source_url as string | null) ?? null,
    status: String(row.status),
  };
}

const SLOT_COLUMNS = `slot_id, platform, code, name, slot_type, chars_max, dur_min, dur_max,
                      traffic, safe, conv, load, score_source, risk, gate, source_url, status`;

export async function listPublishSlots(
  pool: Pool,
  filters: { platform: string | null; status: string | null; gate: string | null },
): Promise<SlotView[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (filters.platform) {
    params.push(filters.platform);
    where.push(`platform = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  if (filters.gate) {
    params.push(filters.gate);
    where.push(`gate = $${params.length}`);
  }
  const sql = `SELECT ${SLOT_COLUMNS} FROM publish_slots
               ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY code`;
  return (await pool.query(sql, params)).rows.map(rowToSlot);
}

export async function createPublishSlot(
  pool: Pool,
  item: SlotItem,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<SlotView> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const taken = await client.query(`SELECT 1 FROM publish_slots WHERE code = $1`, [item.code]);
    if (taken.rowCount && taken.rowCount > 0) throw new AppError(409, `slot code taken: ${item.code}`);
    const slotId = randomUUID();
    const result = await client.query(
      `INSERT INTO publish_slots
         (slot_id, platform, code, name, slot_type, chars_max, dur_min, dur_max,
          traffic, safe, conv, load, score_source, risk, gate, source_url, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
               'manual_eval', $13, 'approved', $14, 'active', $15)
       RETURNING ${SLOT_COLUMNS}`,
      [
        slotId, item.platform, item.code, item.name, item.slot_type,
        item.chars_max, item.dur_min, item.dur_max,
        item.traffic, item.safe, item.conv, item.load,
        item.risk, item.source_url, actor.id,
      ],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'slot.create',
      entityType: 'publish_slot',
      entityId: slotId,
      detail: { code: item.code },
      via,
    });
    await client.query('COMMIT');
    return rowToSlot(result.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function createAiSlotCandidate(
  pool: Pool,
  item: SlotAiCandidateItem,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<SlotView> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const taken = await client.query(`SELECT 1 FROM publish_slots WHERE code = $1`, [item.code]);
    if (taken.rowCount && taken.rowCount > 0) throw new AppError(409, `slot code taken: ${item.code}`);
    const slotId = randomUUID();
    const result = await client.query(
      `INSERT INTO publish_slots
         (slot_id, platform, code, name, slot_type, chars_max, dur_min, dur_max,
          traffic, safe, conv, load, score_source, risk, gate, source_url, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0, 0, 0,
               'ai', $9, 'pending_gate', $10, 'active', $11)
       RETURNING ${SLOT_COLUMNS}`,
      [
        slotId, item.platform, item.code, item.name, item.slot_type,
        item.chars_max, item.dur_min, item.dur_max,
        item.risk, item.source_url, actor.id,
      ],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'slot.ai_candidate_create',
      entityType: 'publish_slot',
      entityId: slotId,
      detail: { code: item.code },
      via,
    });
    await client.query('COMMIT');
    return rowToSlot(result.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function approveSlotCandidate(
  pool: Pool,
  slotId: string,
  dims: { traffic: number; safe: number; conv: number; load: number },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<SlotView> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT code, gate FROM publish_slots WHERE slot_id = $1 FOR UPDATE`,
      [slotId],
    );
    if (found.rowCount === 0) throw new AppError(404, `slot not found: ${slotId}`);
    const code = String(found.rows[0]!.code);
    const gate = String(found.rows[0]!.gate);
    if (gate !== 'pending_gate') {
      throw new AppError(409, `slot ${code} is in gate ${gate}, only pending_gate can be approved`);
    }
    const updated = await client.query(
      `UPDATE publish_slots
          SET traffic = $2, safe = $3, conv = $4, load = $5,
              score_source = 'manual_eval', gate = 'approved', updated_at = now()
        WHERE slot_id = $1
        RETURNING ${SLOT_COLUMNS}`,
      [slotId, dims.traffic, dims.safe, dims.conv, dims.load],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'slot.ai_candidate_approve',
      entityType: 'publish_slot',
      entityId: slotId,
      detail: {
        code,
        dims: { traffic: dims.traffic, safe: dims.safe, conv: dims.conv, load: dims.load },
      },
      via,
    });
    await client.query('COMMIT');
    return rowToSlot(updated.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updatePublishSlot(
  pool: Pool,
  slotId: string,
  item: SlotItem,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<SlotView> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT ${SLOT_COLUMNS} FROM publish_slots WHERE slot_id = $1 FOR UPDATE`,
      [slotId],
    );
    if (existing.rowCount === 0) throw new AppError(404, `slot not found: ${slotId}`);
    const clash = await client.query(
      `SELECT 1 FROM publish_slots WHERE code = $1 AND slot_id <> $2`,
      [item.code, slotId],
    );
    if (clash.rowCount && clash.rowCount > 0) throw new AppError(409, `slot code taken: ${item.code}`);
    const before = rowToSlot(existing.rows[0]!);
    const updated = await client.query(
      `UPDATE publish_slots
          SET platform = $2, code = $3, name = $4, slot_type = $5,
              chars_max = $6, dur_min = $7, dur_max = $8,
              traffic = $9, safe = $10, conv = $11, load = $12,
              risk = $13, source_url = $14, updated_at = now()
        WHERE slot_id = $1
        RETURNING ${SLOT_COLUMNS}`,
      [
        slotId, item.platform, item.code, item.name, item.slot_type,
        item.chars_max, item.dur_min, item.dur_max,
        item.traffic, item.safe, item.conv, item.load,
        item.risk, item.source_url,
      ],
    );
    const after = rowToSlot(updated.rows[0]!);
    const fitDimChanges: Record<string, { before: number; after: number }> = {};
    for (const dim of FIT_DIMS) {
      if (before[dim] !== after[dim]) fitDimChanges[dim] = { before: before[dim], after: after[dim] };
    }
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'slot.update',
      entityType: 'publish_slot',
      entityId: slotId,
      detail: { code: after.code, fit_dim_changes: fitDimChanges },
      via,
    });
    await client.query('COMMIT');
    return after;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archivePublishSlot(
  pool: Pool,
  slotId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(`SELECT code FROM publish_slots WHERE slot_id = $1`, [slotId]);
    if (found.rowCount === 0) throw new AppError(404, `slot not found: ${slotId}`);
    const code = String(found.rows[0]!.code);
    await client.query(
      `UPDATE publish_slots SET status = 'archived', updated_at = now() WHERE slot_id = $1`,
      [slotId],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'slot.archive',
      entityType: 'publish_slot',
      entityId: slotId,
      detail: { code },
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

export async function computeSlotFitScore(
  pool: Pool,
  slotId: string,
  goal: string,
): Promise<Record<string, unknown>> {
  const slotResult = await pool.query(`SELECT ${SLOT_COLUMNS} FROM publish_slots WHERE slot_id = $1`, [slotId]);
  if (slotResult.rowCount === 0) throw new AppError(404, `slot not found: ${slotId}`);
  const slot = rowToSlot(slotResult.rows[0]!);
  const weightResult = await pool.query<{ weights: Record<string, number> }>(
    `SELECT weights FROM goal_fit_weights WHERE goal = $1`,
    [goal],
  );
  if ((weightResult.rowCount ?? 0) === 0) {
    return {
      slot_id: slotId,
      goal,
      fit_score: null,
      incomplete: true,
      breakdown: FIT_DIMS.map((dim) => ({
        dim,
        score: slot[dim],
        weight: null,
        contribution: null,
      })),
      learning: null,
    };
  }
  const weights = weightResult.rows[0]!.weights;
  let total = 0;
  for (const dim of FIT_DIMS) total += slot[dim] * weights[dim]!;
  return {
    slot_id: slotId,
    goal,
    fit_score: total,
    incomplete: false,
    breakdown: FIT_DIMS.map((dim) => ({
      dim,
      score: slot[dim],
      weight: weights[dim],
      contribution: slot[dim] * weights[dim]!,
    })),
    learning: null,
  };
}
