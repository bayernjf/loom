import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export const SELECTOR_LEVELS = ['slot_type', 'platform', 'platform_slot_type', 'slot'] as const;
export type SelectorLevel = (typeof SELECTOR_LEVELS)[number];
export const EFFECTS = ['blocked', 'partial'] as const;
export type RuleEffect = (typeof EFFECTS)[number];

const LEVEL_PRIORITY: Record<string, number> = {
  slot_type: 0,
  platform: 1,
  platform_slot_type: 2,
  slot: 3,
};
const EFFECT_SEVERITY: Record<string, number> = { partial: 0, blocked: 1 };

export interface RuleItem {
  selector_level: string;
  platform: string | null;
  slot_type: string | null;
  slot_id: string | null;
  country: string | null;
  effect: string;
  note: string | null;
}

export interface PlatformRuleView extends RuleItem {
  rule_id: string;
  status: string;
}

export function validateSelector(item: Pick<RuleItem, 'selector_level' | 'platform' | 'slot_type' | 'slot_id'>): string[] {
  if (!SELECTOR_LEVELS.includes(item.selector_level as SelectorLevel)) {
    return [`unknown_selector_level:${item.selector_level}`];
  }
  const violations: string[] = [];
  if (['platform', 'platform_slot_type', 'slot'].includes(item.selector_level) && !item.platform) {
    violations.push('platform_required');
  }
  if (['slot_type', 'platform_slot_type'].includes(item.selector_level) && !item.slot_type) {
    violations.push('slot_type_required');
  }
  if (item.selector_level === 'slot' && !item.slot_id) violations.push('slot_id_required');
  return violations;
}

export function validateRuleItem(item: RuleItem): string[] {
  const violations = validateSelector(item);
  if (!EFFECTS.includes(item.effect as RuleEffect)) violations.push(`unknown_effect:${item.effect}`);
  return violations;
}

function conditionKey(rule: RuleItem): string {
  return JSON.stringify([rule.selector_level, rule.platform, rule.slot_type, rule.slot_id, rule.country]);
}

export function findConflicts(existing: PlatformRuleView[], candidate: RuleItem): PlatformRuleView[] {
  const key = conditionKey(candidate);
  return existing.filter(
    (rule) => rule.status === 'active' && conditionKey(rule) === key && rule.effect !== candidate.effect,
  );
}

export function resolveEffect(matched: PlatformRuleView[]): string | null {
  if (matched.length === 0) return null;
  let best = matched[0]!;
  for (const rule of matched) {
    const a = [LEVEL_PRIORITY[rule.selector_level] ?? -1, EFFECT_SEVERITY[rule.effect] ?? -1];
    const b = [LEVEL_PRIORITY[best.selector_level] ?? -1, EFFECT_SEVERITY[best.effect] ?? -1];
    if (a[0]! > b[0]! || (a[0] === b[0] && a[1]! > b[1]!)) best = rule;
  }
  const highest = LEVEL_PRIORITY[best.selector_level] ?? -1;
  const sameLevel = matched.filter((rule) => (LEVEL_PRIORITY[rule.selector_level] ?? -1) === highest);
  return sameLevel.reduce((winner, rule) =>
    (EFFECT_SEVERITY[rule.effect] ?? -1) > (EFFECT_SEVERITY[winner.effect] ?? -1) ? rule : winner,
  ).effect;
}

function rowToRule(row: Record<string, unknown>): PlatformRuleView {
  return {
    rule_id: String(row.rule_id),
    selector_level: String(row.selector_level),
    platform: (row.platform as string | null) ?? null,
    slot_type: (row.slot_type as string | null) ?? null,
    slot_id: (row.slot_id as string | null) ?? null,
    country: (row.country as string | null) ?? null,
    effect: String(row.effect),
    note: (row.note as string | null) ?? null,
    status: String(row.status),
  };
}

const RULE_COLUMNS = `rule_id, selector_level, platform, slot_type, slot_id, country, effect, note, status`;

export async function listPlatformRules(
  pool: Pool,
  filters: { platform: string | null; slot_type: string | null; status: string | null },
): Promise<PlatformRuleView[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (filters.platform) {
    params.push(filters.platform);
    where.push(`platform = $${params.length}`);
  }
  if (filters.slot_type) {
    params.push(filters.slot_type);
    where.push(`slot_type = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  const sql = `SELECT ${RULE_COLUMNS} FROM platform_rules
               ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY created_at`;
  return (await pool.query(sql, params)).rows.map(rowToRule);
}

export async function createPlatformRule(
  pool: Pool,
  item: RuleItem,
  overwrite: boolean,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<PlatformRuleView> {
  const violations = validateRuleItem(item);
  if (violations.length > 0) throw new AppError(422, { violations });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = (await client.query(`SELECT ${RULE_COLUMNS} FROM platform_rules`)).rows.map(rowToRule);
    const conflicts = findConflicts(existing, item);
    if (conflicts.length > 0 && !overwrite) {
      throw new AppError(409, {
        detail: 'conflicting rules at same level/condition; resend with overwrite=true to replace',
        conflicts,
      });
    }
    const conflictIds = conflicts.map((rule) => rule.rule_id);
    if (conflictIds.length > 0) {
      await client.query(
        `UPDATE platform_rules SET status = 'archived' WHERE rule_id = ANY($1::text[])`,
        [conflictIds],
      );
    }
    const ruleId = randomUUID();
    const inserted = await client.query(
      `INSERT INTO platform_rules
         (rule_id, selector_level, platform, slot_type, slot_id, country, effect, note, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9)
       RETURNING ${RULE_COLUMNS}`,
      [
        ruleId, item.selector_level, item.platform, item.slot_type, item.slot_id,
        item.country, item.effect, item.note, actor.id,
      ],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'rule.create',
      entityType: 'platform_rule',
      entityId: ruleId,
      detail: { level: item.selector_level, effect: item.effect, overwritten: conflictIds },
      via,
    });
    await client.query('COMMIT');
    return rowToRule(inserted.rows[0]!);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archivePlatformRule(
  pool: Pool,
  ruleId: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT selector_level, effect FROM platform_rules WHERE rule_id = $1`,
      [ruleId],
    );
    if (found.rowCount === 0) throw new AppError(404, `rule not found: ${ruleId}`);
    await client.query(`UPDATE platform_rules SET status = 'archived' WHERE rule_id = $1`, [ruleId]);
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'rule.archive',
      entityType: 'platform_rule',
      entityId: ruleId,
      detail: { level: found.rows[0]!.selector_level, effect: found.rows[0]!.effect },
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

export interface PlatformEventView {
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

export async function matchPlatformRules(
  pool: Pool,
  input: { platform: string; slot_type: string; slot_id: string | null; country: string | null },
): Promise<{ effect: string | null; matched_rule_ids: string[]; events: PlatformEventView[] }> {
  const rules = (
    await pool.query(`SELECT ${RULE_COLUMNS} FROM platform_rules WHERE status = 'active' ORDER BY created_at`)
  ).rows.map(rowToRule);
  const matched = rules.filter(
    (rule) =>
      (rule.platform === null || rule.platform === input.platform)
      && (rule.slot_type === null || rule.slot_type === input.slot_type)
      && (rule.slot_id === null || rule.slot_id === input.slot_id)
      && (rule.country === null || rule.country === input.country),
  );

  const eventParams: unknown[] = [input.platform, new Date()];
  let eventSql = `SELECT event_id, platform, slot_id, event_type, severity, effective_start,
                         effective_end, note, status
                    FROM platform_dynamic_events
                   WHERE platform = $1 AND status = 'active'
                     AND effective_start <= $2
                     AND (effective_end IS NULL OR effective_end >= $2)`;
  if (input.slot_id !== null) {
    eventParams.push(input.slot_id);
    eventSql += ` AND (slot_id = $3 OR slot_id IS NULL)`;
  }
  eventSql += ` ORDER BY effective_start DESC`;
  const eventRows = (await pool.query(eventSql, eventParams)).rows;

  return {
    effect: resolveEffect(matched),
    matched_rule_ids: matched.map((rule) => rule.rule_id),
    events: eventRows.map((row) => ({
      event_id: String(row.event_id),
      platform: String(row.platform),
      slot_id: (row.slot_id as string | null) ?? null,
      event_type: String(row.event_type),
      severity: String(row.severity),
      effective_start: iso(row.effective_start)!,
      effective_end: iso(row.effective_end),
      note: (row.note as string | null) ?? null,
      status: String(row.status),
    })),
  };
}
