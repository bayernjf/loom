import type { Pool, PoolClient } from 'pg';

import { appendAudit } from './audit.js';
import { rescanForEntry, type AdminWordlistRow } from './compliance_read.js';
import { LockLost } from './leader_lock.js';

export interface SlaJobFlags {
  discardPurgeEnabled: boolean;
  discardPurgeBatch: number;
  pcpWeeklyScanEnabled: boolean;
  pcpAiRecalcEnabled: boolean;
  videoRealEnabled: boolean;
}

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

async function knobNumber(client: PoolClient, key: string, fallback: number): Promise<number> {
  const result = await client.query<{ value: unknown }>(
    'SELECT value FROM config_items WHERE key = $1',
    [key],
  );
  const value = result.rows[0]?.value;
  if (value === undefined || value === null) return fallback;
  const num = typeof value === 'object' && value !== null && 'value' in value
    ? Number((value as { value: unknown }).value)
    : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export async function jobTodoEscalation(client: PoolClient, now: Date): Promise<number> {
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
  return result.rows.length;
}

export async function jobAtomEvidenceTimeout(client: PoolClient, now: Date): Promise<number> {
  const due = await client.query<{ candidate_id: string; tenant_id: string }>(
    `SELECT candidate_id, tenant_id FROM atom_candidates
      WHERE status = 'pending_evidence'
        AND evidence_due_at IS NOT NULL
        AND evidence_due_at <= $1
      ORDER BY candidate_id
      FOR UPDATE`,
    [now],
  );
  for (const cand of due.rows) {
    await client.query(
      `UPDATE atom_candidates
          SET status = 'rejected', reject_reason = 'evidence_timeout', decided_at = $2
        WHERE candidate_id = $1`,
      [cand.candidate_id, now],
    );
    await client.query(
      `UPDATE ops_todos
          SET status = 'resolved', resolved_at = $2, resolution = 'evidence_timeout'
        WHERE todo_type = 'evidence' AND entity_type = 'atom_candidate'
          AND entity_id = $1 AND status = 'open'`,
      [cand.candidate_id, now],
    );
    await appendAudit(client, {
      tenantId: cand.tenant_id,
      actorId: null,
      actorRoles: null,
      action: 'atom.evidence_timeout',
      entityType: 'atom_candidate',
      entityId: cand.candidate_id,
      via: 'declared',
    });
  }
  return due.rows.length;
}

export async function jobPwcCooldownRelease(client: PoolClient, now: Date): Promise<number> {
  const result = await client.query(
    `UPDATE pwc_platform_states
        SET state = 'available', cooldown_until = NULL
      WHERE state = 'cooldown' AND cooldown_until IS NOT NULL AND cooldown_until <= $1`,
    [now],
  );
  return result.rowCount ?? 0;
}

const WORDLIST_COLUMNS = `entry_id, word, level, action, downgrade_target, country, industry,
  layer, status, effective_from, effective_until, activated_at`;

export async function jobWordlistActivation(client: PoolClient, now: Date): Promise<number> {
  const pending = await client.query<AdminWordlistRow>(
    `SELECT ${WORDLIST_COLUMNS} FROM compliance_wordlist
      WHERE status = 'active' AND activated_at IS NULL
        AND effective_from IS NOT NULL AND effective_from <= $1
      ORDER BY entry_id
      FOR UPDATE`,
    [now],
  );
  for (const entry of pending.rows) {
    await client.query(
      'UPDATE compliance_wordlist SET activated_at = $2 WHERE entry_id = $1',
      [entry.entry_id, now],
    );
    await rescanForEntry(client, { ...entry, activated_at: now });
  }
  return pending.rows.length;
}

export async function jobDiscardPurge(
  client: PoolClient,
  now: Date,
  flags: SlaJobFlags,
): Promise<number> {
  if (!flags.discardPurgeEnabled) return 0;
  const retentionDays = Math.trunc(await knobNumber(client, 'content.discard_retention_days', 180));
  const cutoff = new Date(now.getTime() - retentionDays * 86400 * 1000);
  const expired = await client.query<{
    content_id: string;
    tenant_id: string;
    final_id: string | null;
    language: string | null;
    kind: string | null;
    discard_reason: string | null;
    updated_at: Date | null;
  }>(
    `SELECT content_id, tenant_id, final_id, language, kind, discard_reason, updated_at
       FROM content_products c
      WHERE status = 'discarded'
        AND updated_at IS NOT NULL
        AND updated_at <= $1
        AND NOT EXISTS (SELECT 1 FROM effect_records er WHERE er.matched_content_id = c.content_id)
        AND NOT EXISTS (SELECT 1 FROM effect_claims ec WHERE ec.content_id = c.content_id)
        AND NOT EXISTS (SELECT 1 FROM import_jobs ij WHERE ij.content_id = c.content_id)
      ORDER BY updated_at ASC, content_id ASC
      LIMIT $2`,
    [cutoff, flags.discardPurgeBatch],
  );
  for (const content of expired.rows) {
    await client.query('DELETE FROM content_products WHERE content_id = $1', [content.content_id]);
    await appendAudit(client, {
      tenantId: content.tenant_id,
      actorId: null,
      actorRoles: null,
      action: 'content.discard_purged',
      entityType: 'content_product',
      entityId: content.content_id,
      detail: {
        final_id: content.final_id,
        language: content.language,
        kind: content.kind,
        discard_reason: content.discard_reason,
        discarded_at: content.updated_at ? new Date(content.updated_at).toISOString() : null,
        retention_days: retentionDays,
      },
      via: 'declared',
    });
  }
  return expired.rows.length;
}

function weeklyRecalcAnchor(now: Date, weekday: number, hour: number, tzOffsetHours: number): Date {
  const localMs = now.getTime() + tzOffsetHours * 3600 * 1000;
  const local = new Date(localMs);
  const jsDay = local.getUTCDay();
  const pyWeekday = (jsDay + 6) % 7;
  let anchorLocalMs = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
    hour,
    0,
    0,
    0,
  );
  anchorLocalMs -= ((pyWeekday - weekday + 7) % 7) * 86400 * 1000;
  if (anchorLocalMs > localMs) anchorLocalMs -= 7 * 86400 * 1000;
  return new Date(anchorLocalMs - tzOffsetHours * 3600 * 1000);
}

export async function jobPcpWeeklyRecalcScan(
  client: PoolClient,
  now: Date,
  flags: SlaJobFlags,
): Promise<number> {
  if (!flags.pcpWeeklyScanEnabled) return 0;
  const weekday = Math.trunc(await knobNumber(client, 'platform.recalc_weekday', 0));
  const hour = Math.trunc(await knobNumber(client, 'platform.recalc_hour', 2));
  const tzOffset = Math.trunc(await knobNumber(client, 'platform.recalc_tz_offset_hours', 8));
  const dueDays = Math.trunc(await knobNumber(client, 'platform.recalc_todo_due_days', 7));
  const anchor = weeklyRecalcAnchor(now, weekday, hour, tzOffset);
  const cycleStart = new Date(anchor.getTime() - 7 * 86400 * 1000);
  const events = await client.query<{ event_id: string; platform: string }>(
    `SELECT event_id, platform FROM platform_dynamic_events
      WHERE status = 'active' AND effective_start > $1 AND effective_start <= $2
      ORDER BY platform, effective_start`,
    [cycleStart, anchor],
  );
  if (events.rows.length === 0) return 0;
  const hitsByPlatform = new Map<string, string[]>();
  for (const event of events.rows) {
    const list = hitsByPlatform.get(event.platform) ?? [];
    list.push(event.event_id);
    hitsByPlatform.set(event.platform, list);
  }
  let acted = 0;
  const dueAt = new Date(now.getTime() + dueDays * 86400 * 1000);
  for (const platform of [...hitsByPlatform.keys()].sort()) {
    const eventIds = hitsByPlatform.get(platform)!;
    const pcps = await client.query<{
      pcp_id: string;
      tenant_id: string;
      product_space_id: string;
    }>(
      `SELECT pcp_id, tenant_id, product_space_id FROM pcp_weight_tables
        WHERE platform = $1 AND status = 'active' ORDER BY pcp_id`,
      [platform],
    );
    for (const pcp of pcps.rows) {
      const pending = await client.query(
        `SELECT 1 FROM pcp_recalc_candidates
          WHERE pcp_id = $1 AND status = 'pending' LIMIT 1`,
        [pcp.pcp_id],
      );
      if (pending.rows[0]) continue;
      const open = await client.query<{ todo_id: string }>(
        `SELECT todo_id FROM ops_todos
          WHERE todo_type = 'pcp_weekly_recalc' AND entity_type = 'pcp_weight_table'
            AND entity_id = $1 AND status IN ('open', 'escalated')
          ORDER BY created_at DESC LIMIT 1`,
        [pcp.pcp_id],
      );
      if (!open.rows[0]) {
        const last = await client.query<{ last_at: Date | null }>(
          `SELECT MAX(created_at) AS last_at FROM ops_todos
            WHERE todo_type = 'pcp_weekly_recalc' AND entity_type = 'pcp_weight_table'
              AND entity_id = $1`,
          [pcp.pcp_id],
        );
        const lastAt = last.rows[0]?.last_at;
        if (lastAt && new Date(lastAt).getTime() >= cycleStart.getTime()) continue;
      }
      const detail = {
        platform,
        product_space_id: pcp.product_space_id,
        pcp_id: pcp.pcp_id,
        event_ids: eventIds,
        event_count: eventIds.length,
        cycle_start: cycleStart.toISOString(),
        anchor: anchor.toISOString(),
        next_step: '人工提交 recalc 候选并过 Gate（不自动改权重）',
      };
      if (!open.rows[0]) {
        await client.query(
          `INSERT INTO ops_todos
             (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
              detail, due_at, created_at)
           VALUES (gen_random_uuid(), $1, 'pcp_weekly_recalc', 'pcp_weight_table', $2, 'open',
                   'operations', $3::jsonb, $4, now())`,
          [pcp.tenant_id, pcp.pcp_id, JSON.stringify({ ...detail, renewed: false }), dueAt],
        );
      } else {
        await client.query(
          `UPDATE ops_todos
              SET detail = $2::jsonb, due_at = $3, assignee_role = 'operations'
            WHERE todo_id = $1`,
          [open.rows[0].todo_id, JSON.stringify({ ...detail, renewed: true }), dueAt],
        );
      }
      await appendAudit(client, {
        tenantId: pcp.tenant_id,
        actorId: null,
        actorRoles: null,
        action: 'signal.pcp_weekly_recalc_todo',
        entityType: 'pcp_weight_table',
        entityId: pcp.pcp_id,
        detail: { ...detail, renewed: Boolean(open.rows[0]) },
        via: 'declared',
      });
      acted += 1;
    }
  }
  return acted;
}

type JobFn = (client: PoolClient, now: Date, flags: SlaJobFlags) => Promise<number>;

interface JobEntry {
  name: string;
  fn: JobFn;
}

const JOBS: JobEntry[] = [
  { name: 'todo_escalation', fn: (c, now) => jobTodoEscalation(c, now) },
  { name: 'atom_evidence_timeout', fn: (c, now) => jobAtomEvidenceTimeout(c, now) },
  { name: 'pwc_cooldown_release', fn: (c, now) => jobPwcCooldownRelease(c, now) },
  { name: 'wordlist_activation', fn: (c, now) => jobWordlistActivation(c, now) },
  { name: 'discard_purge', fn: (c, now, flags) => jobDiscardPurge(c, now, flags) },
  { name: 'pcp_weekly_recalc_scan', fn: (c, now, flags) => jobPcpWeeklyRecalcScan(c, now, flags) },
  { name: 'pcp_ai_recalc_propose', fn: async () => 0 },
  { name: 'video_generation_poll', fn: async () => 0 },
];

export async function claimSweepTick(
  pool: Pool,
  lockName: string,
  fence: number | null,
  owner: string | null,
): Promise<'acquired' | 'held' | 'lost'> {
  if (fence === null) return 'held';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ fence: number }>(
      `SELECT fence FROM sweep_tick_claims WHERE lock_name = $1 FOR UPDATE`,
      [lockName],
    );
    let outcome: 'acquired' | 'held' | 'lost';
    if (!existing.rows[0]) {
      await client.query(
        `INSERT INTO sweep_tick_claims (lock_name, fence, claimed_by)
         VALUES ($1, $2, $3)`,
        [lockName, fence, owner],
      );
      outcome = 'acquired';
    } else if (existing.rows[0].fence === fence) {
      outcome = 'held';
    } else if (existing.rows[0].fence < fence) {
      await client.query(
        `UPDATE sweep_tick_claims
            SET fence = $2, claimed_by = $3, claimed_at = now(), updated_at = now()
          WHERE lock_name = $1`,
        [lockName, fence, owner],
      );
      outcome = 'acquired';
    } else {
      outcome = 'lost';
    }
    if (outcome === 'lost') {
      await client.query('ROLLBACK');
    } else {
      await client.query('COMMIT');
    }
    return outcome;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export const SLA_JOB_NAMES = JOBS.map((job) => job.name);

export async function runSlaJobs(
  pool: Pool,
  flags: SlaJobFlags,
  options: {
    now?: Date;
    only?: string[];
    checkpoint?: () => void;
    commitGuard?: (client: PoolClient) => Promise<boolean>;
  } = {},
): Promise<Record<string, { changed?: number; error?: string }>> {
  const now = options.now ?? new Date();
  const selected = JOBS.filter((job) => !options.only || options.only.includes(job.name));
  const report: Record<string, { changed?: number; error?: string }> = {};
  for (const job of selected) {
    options.checkpoint?.();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const changed = await job.fn(client, now, flags);
      if (options.commitGuard && !(await options.commitGuard(client))) {
        await client.query('ROLLBACK');
        report[job.name] = { error: 'LockLost: fence overtaken before commit' };
        throw new LockLost(`sweep job ${job.name} rejected by fence gate before commit`);
      }
      await client.query('COMMIT');
      report[job.name] = { changed };
    } catch (error) {
      if (error instanceof LockLost) throw error;
      await client.query('ROLLBACK').catch(() => undefined);
      const name = error instanceof Error && error.name ? error.name : 'Error';
      const message = error instanceof Error ? error.message : String(error);
      report[job.name] = { error: `${name}: ${message}` };
    } finally {
      client.release();
    }
  }
  return report;
}
