import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit } from './audit.js';
import { invokePwcBuildInternal } from './pwc_build_invoke.js';

type SystemActor = { id: string; roles: string[] };
const SYSTEM_ACTOR: SystemActor = { id: 'system:llm-gateway', roles: ['operations'] };

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function reasonOf(error: unknown): string {
  if (error instanceof AppError) {
    if (error.statusCode === 404) {
      return String(error.detail).includes('product space') ? 'ProductSpaceNotFound' : 'ModelNotFound';
    }
    if (error.statusCode === 422) return 'ModelConfigError';
    if (error.statusCode === 409) {
      const detail = String(error.detail);
      if (detail.includes('approved FieldPool')) return 'PoolNotApproved';
      if (detail.includes('approved atoms spanning')) return 'PwcBuildNotReady';
      return 'ModelUnavailable';
    }
    return 'GenerationUpstreamError';
  }
  return error instanceof Error ? error.name : 'Error';
}

function isTransient(error: unknown): boolean {
  return error instanceof AppError ? error.statusCode === 502 : true;
}

async function recordTerminalFailure(
  pool: Pool,
  requested: { run_id: string; tenant_id: string; product_space_id: string },
  error: unknown,
  attempts?: number,
) {
  const reason = reasonOf(error);
  const message = error instanceof Error ? error.message : String(error);
  await pool.query(
    `INSERT INTO skill_runs
       (run_id, skill_id, wf_id, tenant_id, product_space_id, status, source,
        input, error, created_by)
     VALUES ($1, 'PWC-BUILDER', 'WF-04', $2, $3, 'failed', 'llm_auto',
             $4::jsonb, $5, $6)`,
    [
      randomUUID(),
      requested.tenant_id, requested.product_space_id,
      JSON.stringify({ restock_request_id: requested.run_id }),
      `${reason}: ${message}`, SYSTEM_ACTOR.id,
    ],
  );
  const detail: Record<string, unknown> = { reason, terminal: true };
  if (attempts !== undefined) detail.attempts = attempts;
  const client = await pool.connect();
  try {
    await appendAudit(client, {
      tenantId: requested.tenant_id, actorId: SYSTEM_ACTOR.id, actorRoles: [], via: 'declared',
      action: 'skill7.restock_failed', entityType: 'skill_run', entityId: requested.run_id,
      detail,
    });
  } finally {
    client.release();
  }
}

export async function runRestock(
  pool: Pool,
  options: { limit?: number | undefined; honorBackoff?: boolean | undefined; fence?: number | null | undefined } = {},
) {
  const limit = options.limit ?? envNumber('RESTOCK_BATCH_SIZE', 20);
  const honorBackoff = options.honorBackoff ?? true;
  const fence = options.fence ?? null;
  const requestedResult = await pool.query<{
    run_id: string; tenant_id: string; product_space_id: string;
  }>(
    `SELECT run_id, tenant_id, product_space_id FROM skill_runs
      WHERE skill_id = 'PWC-BUILDER' AND status = 'requested' AND source = 'restock_auto'
      ORDER BY created_at ASC`,
  );
  const consumedResult = await pool.query<{ input: unknown }>(
    "SELECT input FROM skill_runs WHERE source = 'llm_auto'",
  );
  const consumed = new Set<string>();
  for (const row of consumedResult.rows) {
    if (row.input && typeof row.input === 'object' && !Array.isArray(row.input)) {
      const id = (row.input as Record<string, unknown>).restock_request_id;
      if (id) consumed.add(String(id));
    }
  }
  let pending = requestedResult.rows.filter((row) => !consumed.has(row.run_id));
  if (honorBackoff && pending.length) {
    const ids = pending.map((row) => row.run_id);
    const states = await pool.query<{ request_id: string; next_attempt_at: Date }>(
      'SELECT request_id, next_attempt_at FROM restock_retry_state WHERE request_id = ANY($1)',
      [ids],
    );
    const stateById = new Map(states.rows.map((row) => [row.request_id, row]));
    const now = Date.now();
    pending = pending.filter((row) => {
      const state = stateById.get(row.run_id);
      return !state || new Date(state.next_attempt_at).getTime() <= now;
    });
  }
  pending = pending.slice(0, limit);
  const report: Record<string, Record<string, unknown>> = {};
  for (const requested of pending) {
    const requestId = requested.run_id;
    if (fence !== null) {
      const claim = await pool.query(
        `INSERT INTO restock_claims (request_id, fence, claimed_by, claimed_at)
         VALUES ($1, $2, 'restock-run', now())
         ON CONFLICT (request_id) DO UPDATE
            SET fence = EXCLUDED.fence, claimed_by = EXCLUDED.claimed_by, claimed_at = now()
          WHERE restock_claims.fence < EXCLUDED.fence
         RETURNING request_id`,
        [requestId, fence],
      );
      if (!claim.rows[0]) {
        const existing = await pool.query<{ fence: number }>(
          'SELECT fence FROM restock_claims WHERE request_id = $1', [requestId],
        );
        if (existing.rows[0] && existing.rows[0].fence > fence) {
          report[requestId] = { status: 'skipped_lost' };
          continue;
        }
      }
    }
    try {
      const delivered = await invokePwcBuildInternal(
        pool, requested.product_space_id, SYSTEM_ACTOR, 'declared',
        { restockRequestId: requestId, requireOperations: false },
      );
      if (fence !== null) {
        const current = await pool.query(
          `UPDATE restock_claims SET updated_at = now()
            WHERE request_id = $1 AND fence = $2`,
          [requestId, fence],
        );
        if (current.rowCount === 0) {
          report[requestId] = { status: 'skipped_lost' };
          continue;
        }
      }
      await pool.query('DELETE FROM restock_retry_state WHERE request_id = $1', [requestId]);
      const client = await pool.connect();
      try {
        await appendAudit(client, {
          tenantId: requested.tenant_id, actorId: SYSTEM_ACTOR.id, actorRoles: [], via: 'declared',
          action: 'skill7.restock_delivered', entityType: 'skill_run', entityId: requestId,
          detail: { candidates: delivered.candidate_ids.length },
        });
      } finally {
        client.release();
      }
      report[requestId] = { status: 'succeeded', candidates: delivered.candidate_ids.length };
    } catch (error) {
      if (!isTransient(error)) {
        await pool.query('DELETE FROM restock_retry_state WHERE request_id = $1', [requestId]);
        await recordTerminalFailure(pool, requested, error);
        report[requestId] = { status: 'failed', reason: reasonOf(error) };
        continue;
      }
      const reason = reasonOf(error);
      const existing = await pool.query<{ attempts: number }>(
        'SELECT attempts FROM restock_retry_state WHERE request_id = $1', [requestId],
      );
      const attempts = (existing.rows[0]?.attempts ?? 0) + 1;
      const maxAttempts = envNumber('RESTOCK_BACKOFF_MAX_ATTEMPTS', 5);
      const base = envNumber('RESTOCK_BACKOFF_BASE_SECONDS', 60);
      const cap = envNumber('RESTOCK_BACKOFF_MAX_SECONDS', 1800);
      const delayMs = Math.min(base * 2 ** (attempts - 1), cap) * 1000;
      const escalated = attempts >= maxAttempts;
      if (escalated) {
        await pool.query('DELETE FROM restock_retry_state WHERE request_id = $1', [requestId]);
        await recordTerminalFailure(pool, requested, error, attempts);
        report[requestId] = { status: 'failed', reason, attempts };
        continue;
      }
      await pool.query(
        `INSERT INTO restock_retry_state (request_id, attempts, next_attempt_at, last_reason)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (request_id) DO UPDATE
            SET attempts = EXCLUDED.attempts, next_attempt_at = EXCLUDED.next_attempt_at,
                last_reason = EXCLUDED.last_reason, updated_at = now()`,
        [requestId, attempts, new Date(Date.now() + delayMs), reason],
      );
      const client = await pool.connect();
      try {
        await appendAudit(client, {
          tenantId: requested.tenant_id, actorId: SYSTEM_ACTOR.id, actorRoles: [], via: 'declared',
          action: 'skill7.restock_deferred', entityType: 'skill_run', entityId: requestId,
          detail: { reason, terminal: false, attempts },
        });
      } finally {
        client.release();
      }
      report[requestId] = { status: 'deferred', reason, attempts };
    }
  }
  const values = Object.values(report);
  return {
    claimed: pending.length,
    honor_backoff: honorBackoff,
    succeeded: values.filter((r) => r.status === 'succeeded').length,
    failed: values.filter((r) => r.status === 'failed').length,
    deferred: values.filter((r) => r.status === 'deferred').length,
    skipped_lost: values.filter((r) => r.status === 'skipped_lost').length,
    runs: report,
  };
}
