import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import { goalsIntersect, poolHealth, pwcKnob } from './pwc_rules.js';

type Actor = { id: string; roles: string[] };

interface PwcRow {
  pwc_id: string;
  tenant_id: string;
  product_space_id: string;
  source: string;
  goals: unknown;
  weight: number | null;
  compliance_result: unknown;
  score: number | null;
  score_detail: unknown;
  score_incomplete: boolean;
  dup_of: string | null;
  is_backup: boolean;
  gate_status: string;
  status: string;
  reject_reason: string | null;
  usage_count: number;
  high_reuse: boolean;
  is_hot: boolean;
}

const PWC_COLS = `pwc_id, tenant_id, product_space_id, source, goals, weight,
  compliance_result, score, score_detail, score_incomplete, dup_of, is_backup,
  gate_status, status, reject_reason, usage_count, high_reuse, is_hot`;

export async function consumePwc(
  pool: Pool,
  productSpaceId: string,
  body: {
    platform: string;
    account: string;
    slot: string;
    goals?: string[] | null | undefined;
  },
  actor: Actor,
  via: CredentialVia,
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const psResult = await client.query<{ tenant_id: string }>(
      `SELECT tenant_id FROM product_spaces WHERE product_space_id = $1`,
      [productSpaceId],
    );
    const ps = psResult.rows[0];
    if (!ps) throw new AppError(404, 'product space not found');

    const now = new Date();
    await client.query(
      `UPDATE pwc_platform_states
          SET state = 'available', cooldown_until = NULL
        WHERE state = 'cooldown' AND cooldown_until IS NOT NULL AND cooldown_until <= $1
          AND pwc_id IN (
            SELECT pwc_id FROM condition_packages WHERE product_space_id = $2
          )`,
      [now, productSpaceId],
    );

    const candidates = await client.query<PwcRow>(
      `SELECT ${PWC_COLS} FROM condition_packages
        WHERE product_space_id = $1 AND gate_status = 'approved' AND status = 'ready'
        ORDER BY score DESC NULLS LAST, created_at ASC`,
      [productSpaceId],
    );
    const usedResult = await client.query<{ pwc_id: string }>(
      `SELECT DISTINCT pwc_id FROM pwc_usage_records
        WHERE tenant_id = $1 AND platform = $2 AND account = $3 AND slot = $4`,
      [ps.tenant_id, body.platform, body.account, body.slot],
    );
    const usedKeys = new Set(usedResult.rows.map((row) => row.pwc_id));
    const candidateIds = candidates.rows.map((row) => row.pwc_id);
    const stateResult = await client.query<{
      state_id: string;
      pwc_id: string;
      platform: string;
      state: string;
      cooldown_until: Date | null;
      last_used_at: Date | null;
    }>(
      `SELECT state_id, pwc_id, platform, state, cooldown_until, last_used_at
         FROM pwc_platform_states
        WHERE pwc_id = ANY($1) AND platform = $2`,
      [candidateIds, body.platform],
    );
    const states = new Map(stateResult.rows.map((row) => [row.pwc_id, row]));

    let picked: PwcRow | null = null;
    for (const pwc of candidates.rows) {
      if (usedKeys.has(pwc.pwc_id)) continue;
      const state = states.get(pwc.pwc_id);
      if (state && state.state === 'cooldown') continue;
      if (!goalsIntersect(pwc.goals, body.goals ?? null)) continue;
      picked = pwc;
      break;
    }
    if (!picked) {
      throw new AppError(409, 'no available PWC for this platform/account/slot');
    }

    const recordId = randomUUID();
    await client.query(
      `INSERT INTO pwc_usage_records
         (record_id, tenant_id, pwc_id, platform, account, slot, used_by, used_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [recordId, ps.tenant_id, picked.pwc_id, body.platform, body.account, body.slot, actor.id, now],
    );

    let state = states.get(picked.pwc_id);
    if (!state) {
      const inserted = await client.query<{
        state_id: string;
        pwc_id: string;
        platform: string;
        state: string;
        cooldown_until: Date | null;
        last_used_at: Date | null;
      }>(
        `INSERT INTO pwc_platform_states (state_id, pwc_id, platform, state)
         VALUES ($1, $2, $3, 'available')
         RETURNING state_id, pwc_id, platform, state, cooldown_until, last_used_at`,
        [randomUUID(), picked.pwc_id, body.platform],
      );
      state = inserted.rows[0]!;
      states.set(picked.pwc_id, state);
    }
    const windowDays = await pwcKnob(client, 'pwc.cooldown_window_days');
    const windowStart = new Date(now.getTime() - windowDays * 86400 * 1000);
    const recentResult = await client.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM pwc_usage_records
        WHERE pwc_id = $1 AND platform = $2 AND used_at >= $3 AND used_at <= $4`,
      [picked.pwc_id, body.platform, windowStart, now],
    );
    const recentHits = Number(recentResult.rows[0]?.count ?? 0);
    const cooldownHits = await pwcKnob(client, 'pwc.cooldown_hits');
    const cooldownDays = await pwcKnob(client, 'pwc.cooldown_duration_days');
    let nextState = state.state;
    let cooldownUntil = state.cooldown_until;
    if (recentHits >= cooldownHits) {
      nextState = 'cooldown';
      cooldownUntil = new Date(now.getTime() + cooldownDays * 86400 * 1000);
    }
    await client.query(
      `UPDATE pwc_platform_states
          SET state = $2, cooldown_until = $3, last_used_at = $4
        WHERE state_id = $1`,
      [state.state_id, nextState, cooldownUntil, now],
    );

    const usageResult = await client.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM pwc_usage_records WHERE pwc_id = $1`,
      [picked.pwc_id],
    );
    const usageCount = Number(usageResult.rows[0]?.count ?? 0);
    const cfgRows = await client.query<{
      capacity: number | null;
      target_platforms: unknown;
      high_reuse_n: number | null;
    }>(
      `SELECT capacity, target_platforms, high_reuse_n
         FROM pwc_pool_configs WHERE product_space_id = $1`,
      [productSpaceId],
    );
    const cfg = cfgRows.rows[0];
    const targetPlatforms =
      cfg && Array.isArray(cfg.target_platforms)
        ? cfg.target_platforms.map(String)
        : [];
    const highReuseN =
      cfg && cfg.high_reuse_n !== null && cfg.high_reuse_n !== undefined
        ? Number(cfg.high_reuse_n)
        : null;
    const highReuse =
      picked.high_reuse || (highReuseN !== null && usageCount >= highReuseN);
    const usedPlatformsResult = await client.query<{ platform: string }>(
      `SELECT DISTINCT platform FROM pwc_usage_records WHERE pwc_id = $1`,
      [picked.pwc_id],
    );
    const usedPlatforms = new Set(usedPlatformsResult.rows.map((row) => row.platform));
    const allUsed =
      targetPlatforms.length > 0 && targetPlatforms.every((platform) => usedPlatforms.has(platform));
    const nextStatus = allUsed ? 'used' : picked.status;
    await client.query(
      `UPDATE condition_packages
          SET usage_count = $2, high_reuse = $3, status = $4
        WHERE pwc_id = $1`,
      [picked.pwc_id, usageCount, highReuse, nextStatus],
    );

    await appendAudit(client, {
      tenantId: ps.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pwc.consume',
      entityType: 'condition_package',
      entityId: picked.pwc_id,
      detail: {
        platform: body.platform,
        account: body.account,
        slot: body.slot,
        cooldown: nextState === 'cooldown',
      },
      via,
    });

    const readyResult = await client.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM condition_packages
        WHERE product_space_id = $1 AND gate_status = 'approved' AND status = 'ready'`,
      [productSpaceId],
    );
    const readyCount = Number(readyResult.rows[0]?.count ?? 0);
    const critical = await pwcKnob(client, 'pwc.pool_critical');
    let restockRunId: string | null = null;
    if (readyCount < critical) {
      const cooldownMinutes = await pwcKnob(client, 'pwc.restock_cooldown_minutes');
      const windowStartRestock = new Date(now.getTime() - cooldownMinutes * 60000);
      const recentRun = await client.query<{ run_id: string }>(
        `SELECT run_id FROM skill_runs
          WHERE product_space_id = $1 AND skill_id = 'PWC-BUILDER'
            AND source = 'restock_auto' AND created_at >= $2
          ORDER BY created_at DESC LIMIT 1`,
        [productSpaceId, windowStartRestock],
      );
      if (recentRun.rows.length === 0) {
        const runId = randomUUID();
        await client.query(
          `INSERT INTO skill_runs
             (run_id, skill_id, wf_id, tenant_id, product_space_id, status, source,
              input, created_by, created_at)
           VALUES ($1, 'PWC-BUILDER', 'WF-04', $2, $3, 'requested', 'restock_auto',
                   $4::jsonb, 'system', now())`,
          [
            runId,
            ps.tenant_id,
            productSpaceId,
            JSON.stringify({
              reason: 'pool_below_critical',
              ready_count: readyCount,
              critical,
            }),
          ],
        );
        await appendAudit(client, {
          tenantId: ps.tenant_id,
          actorId: 'system',
          actorRoles: null,
          action: 'skill7.restock_requested',
          entityType: 'skill_run',
          entityId: runId,
          detail: { ready_count: readyCount, critical },
          via: 'declared',
        });
        restockRunId = runId;
      }
    }

    const combos = await client.query<{ atom_id: string }>(
      `SELECT atom_id FROM pwc_combo_items WHERE pwc_id = $1 ORDER BY item_id`,
      [picked.pwc_id],
    );
    await client.query('COMMIT');
    return {
      pwc: {
        pwc_id: picked.pwc_id,
        product_space_id: picked.product_space_id,
        source: picked.source,
        goals: picked.goals,
        weight: picked.weight,
        compliance: picked.compliance_result,
        score: picked.score,
        score_detail: picked.score_detail,
        score_incomplete: picked.score_incomplete,
        dup_of: picked.dup_of,
        is_backup: picked.is_backup,
        gate_status: picked.gate_status,
        status: nextStatus,
        reject_reason: picked.reject_reason,
        usage_count: usageCount,
        high_reuse: highReuse,
        is_hot: picked.is_hot,
        combo_atom_ids: combos.rows.map((row) => row.atom_id),
      },
      usage_record_id: recordId,
      platform_state: {
        platform: state.platform,
        state: nextState,
        cooldown_until: cooldownUntil ? cooldownUntil.toISOString() : null,
      },
      pool_ready_count: readyCount,
      pool_health: await poolHealth(client, readyCount),
      restock_hint: readyCount < critical,
      restock_run_id: restockRunId,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
