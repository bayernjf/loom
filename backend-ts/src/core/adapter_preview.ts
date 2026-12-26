import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import type { Actor } from './config_center.js';
import { resolveEffect } from './platform_rules.js';

interface PwsPreviewRow {
  pws_id: string;
  version: string;
  product_space_id: string;
  status: string;
}

interface RuleRow {
  rule_id: string;
  selector_level: string;
  platform: string | null;
  slot_type: string | null;
  slot_id: string | null;
  country: string | null;
  effect: string;
}

interface EventRow {
  event_id: string;
  platform: string;
  slot_id: string | null;
  event_type: string;
  severity: string;
  effective_start: Date | string;
  effective_end: Date | string | null;
  note: string | null;
  status: string;
}

function isoOffset(value: Date | string): string {
  return new Date(value).toISOString().replace(/\.000Z$/, '+00:00').replace(/Z$/, '+00:00');
}

function eventView(row: EventRow) {
  return {
    event_id: row.event_id,
    platform: row.platform,
    slot_id: row.slot_id,
    event_type: row.event_type,
    severity: row.severity,
    effective_start: isoOffset(row.effective_start),
    effective_end: row.effective_end ? isoOffset(row.effective_end) : null,
    note: row.note,
    status: row.status,
  };
}

async function loadPreviewInputs(
  pool: Pool,
  input: {
    platform: string;
    slot_type: string;
    slot_id: string | null;
    country: string | null;
  },
) {
  const rules = (
    await pool.query<RuleRow>(
      `SELECT rule_id, selector_level, platform, slot_type, slot_id, country, effect
         FROM platform_rules WHERE status = 'active' ORDER BY created_at`,
    )
  ).rows.filter(
    (rule) =>
      (rule.platform === null || rule.platform === input.platform)
      && (rule.slot_type === null || rule.slot_type === input.slot_type)
      && (rule.slot_id === null || rule.slot_id === input.slot_id)
      && (rule.country === null || rule.country === input.country),
  );
  const eventParams: unknown[] = [input.platform, new Date()];
  let eventSql = `SELECT event_id, platform, slot_id, event_type, severity,
                         effective_start, effective_end, note, status
                    FROM platform_dynamic_events
                   WHERE platform = $1 AND status = 'active'
                     AND effective_start <= $2
                     AND (effective_end IS NULL OR effective_end >= $2)`;
  if (input.slot_id !== null) {
    eventParams.push(input.slot_id);
    eventSql += ` AND (slot_id = $3 OR slot_id IS NULL)`;
  }
  eventSql += ` ORDER BY effective_start DESC`;
  const events = (await pool.query<EventRow>(eventSql, eventParams)).rows;
  return { rules, events };
}

function syntheticAdapter(rules: RuleRow[], events: EventRow[]) {
  if (rules.some((rule) => rule.effect === 'blocked')) {
    return {
      missing: false,
      decision: 'block',
      reason: 'platform rule effect=blocked',
      refs: rules.map((rule) => `rule:${rule.rule_id}`),
      gate: 'pending_review',
    };
  }
  if (rules.some((rule) => rule.effect === 'partial')) {
    return {
      missing: false,
      decision: 'downgrade',
      reason: 'platform rule effect=partial',
      refs: rules.map((rule) => `rule:${rule.rule_id}`),
      gate: 'pending_review',
    };
  }
  if (events.length > 0) {
    return {
      missing: false,
      decision: 'pending_review',
      reason: 'active dynamic signal requires human review',
      refs: rules.map((rule) => `rule:${rule.rule_id}`),
      gate: 'pending_review',
    };
  }
  return {
    missing: false,
    decision: 'allow',
    reason: 'no blocking rules or dynamic signals',
    refs: rules.map((rule) => `rule:${rule.rule_id}`),
    gate: 'pending_review',
  };
}

export async function previewPlatformAdapter(
  pool: Pool,
  input: {
    pws_snapshot_id: string;
    platform: string;
    slot_type: string;
    slot_id: string | null;
    country: string | null;
    previewed_by: string;
  },
) {
  const pwsResult = await pool.query<PwsPreviewRow>(
    `SELECT pws_id, version, product_space_id, status
       FROM pws_snapshots WHERE pws_id = $1`,
    [input.pws_snapshot_id],
  );
  const pws = pwsResult.rows[0];
  if (!pws) {
    throw new AppError(404, `pws snapshot not found: ${input.pws_snapshot_id}`);
  }
  const { rules, events } = await loadPreviewInputs(pool, input);
  const ruleViews = rules.map((rule) => ({
    ...rule,
    note: null,
    status: 'active',
  }));
  const effect = resolveEffect(ruleViews);
  const pwsVars = {
    pws_id: pws.pws_id,
    version: pws.version,
    product_space_id: pws.product_space_id,
    frozen: pws.status === 'frozen',
  };
  if (!pwsVars.frozen) {
    return {
      pws: pwsVars,
      input: {
        platform: input.platform,
        slot_type: input.slot_type,
        slot_id: input.slot_id,
        country: input.country,
      },
      platform_rules: {
        effect,
        matched_rule_ids: rules.map((rule) => rule.rule_id),
      },
      dynamic_events: events.map(eventView),
      adapter: {
        missing: true,
        decision: null,
        reason: 'no_frozen_pws',
        refs: [],
        gate: null,
      },
      previewed_by: input.previewed_by,
    };
  }
  const adapter = syntheticAdapter(rules, events);
  return {
    pws: pwsVars,
    input: {
      platform: input.platform,
      slot_type: input.slot_type,
      slot_id: input.slot_id,
      country: input.country,
    },
    platform_rules: {
      effect,
      matched_rule_ids: rules.map((rule) => rule.rule_id),
    },
    dynamic_events: events.map(eventView),
    adapter,
    previewed_by: input.previewed_by,
  };
}

export async function createAdapterCandidate(
  pool: Pool,
  body: {
    pws_snapshot_id: string;
    platform: string;
    slot_type: string;
    slot_id?: string | null | undefined;
    country?: string | null | undefined;
  },
  actor: Actor,
  via: CredentialVia,
) {
  const slotId = body.slot_id ?? null;
  const country = body.country ?? null;
  const pwsResult = await pool.query(
    'SELECT pws_id FROM pws_snapshots WHERE pws_id = $1',
    [body.pws_snapshot_id],
  );
  if (pwsResult.rowCount === 0) {
    throw new AppError(404, `pws snapshot not found: ${body.pws_snapshot_id}`);
  }
  const coalesced = slotId ?? '';
  const existing = await pool.query<{ candidate_id: string }>(
    `SELECT candidate_id FROM platform_adapter_candidates
      WHERE pws_snapshot_id = $1 AND platform = $2 AND slot_type = $3
        AND coalesce_slot_id = $4 AND status = 'pending'
      LIMIT 1`,
    [body.pws_snapshot_id, body.platform, body.slot_type, coalesced],
  );
  if (existing.rows[0]) {
    throw new AppError(409, `pending candidate exists: ${existing.rows[0].candidate_id}`);
  }
  const preview = await previewPlatformAdapter(pool, {
    pws_snapshot_id: body.pws_snapshot_id,
    platform: body.platform,
    slot_type: body.slot_type,
    slot_id: slotId,
    country,
    previewed_by: actor.id,
  });
  const adapter = preview.adapter;
  const candidateId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query<{
      candidate_id: string;
      pws_snapshot_id: string;
      platform: string;
      slot_type: string;
      slot_id: string | null;
      country: string | null;
      source: string;
      decision: string | null;
      reason: string;
      refs: unknown;
      missing: boolean;
      status: string;
      rejected_reason: string | null;
      created_by: string | null;
      created_at: Date;
      approved_by: string | null;
      approved_at: Date | null;
    }>(
      `INSERT INTO platform_adapter_candidates
         (candidate_id, pws_snapshot_id, platform, slot_type, slot_id, coalesce_slot_id,
          country, source, decision, reason, refs, missing, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'synthetic', $8, $9, $10::jsonb, $11, 'pending', $12)
       RETURNING candidate_id, pws_snapshot_id, platform, slot_type, slot_id, country,
                 source, decision, reason, refs, missing, status, rejected_reason,
                 created_by, created_at, approved_by, approved_at`,
      [
        candidateId,
        body.pws_snapshot_id,
        body.platform,
        body.slot_type,
        slotId,
        coalesced,
        country,
        adapter.decision,
        adapter.reason,
        JSON.stringify(adapter.refs),
        adapter.missing,
        actor.id,
      ],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'platform_adapter.candidate_created',
      entityType: 'platform_adapter_candidate',
      entityId: candidateId,
      detail: {
        pws_snapshot_id: body.pws_snapshot_id,
        platform: body.platform,
        decision: adapter.decision,
        missing: adapter.missing,
        source: 'synthetic',
      },
    });
    await client.query('COMMIT');
    const row = inserted.rows[0]!;
    return {
      candidate_id: row.candidate_id,
      pws_snapshot_id: row.pws_snapshot_id,
      platform: row.platform,
      slot_type: row.slot_type,
      slot_id: row.slot_id,
      country: row.country,
      source: row.source,
      decision: row.decision,
      reason: row.reason,
      refs: row.refs,
      missing: row.missing,
      status: row.status,
      rejected_reason: row.rejected_reason,
      created_by: row.created_by,
      created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
      approved_by: row.approved_by,
      approved_at: row.approved_at ? new Date(row.approved_at).toISOString() : null,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const code = (error as { code?: string }).code;
    if (code === '23505') {
      throw new AppError(409, `pending candidate exists: ${candidateId}`);
    }
    throw error;
  } finally {
    client.release();
  }
}
