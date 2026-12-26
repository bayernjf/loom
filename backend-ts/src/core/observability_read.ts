import type { Pool } from 'pg';

import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface DateWindow {
  start: Date;
  end: Date;
  from: string;
  to: string;
}

function parseDateOnly(raw: unknown, name: string): Date | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new AppError(422, `${name}: invalid date`);
  }
  const [y, m, d] = raw.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    throw new AppError(422, `${name}: invalid date`);
  }
  return date;
}

export function resolveWindow(query: Record<string, unknown>): DateWindow {
  const rawFrom = parseDateOnly(query.date_from, 'date_from');
  const rawTo = parseDateOnly(query.date_to, 'date_to');
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const defaultFrom = new Date(today.getTime() - 29 * 24 * 3600 * 1000);
  const fromDate = rawFrom ?? defaultFrom;
  const toDate = rawTo ?? today;
  if (fromDate.getTime() > toDate.getTime()) {
    throw new AppError(422, 'date_from must be on or before date_to');
  }
  const start = fromDate;
  const end = new Date(toDate.getTime() + 24 * 3600 * 1000);
  return {
    start,
    end,
    from: fromDate.toISOString().slice(0, 10),
    to: toDate.toISOString().slice(0, 10),
  };
}

export function parsePaging(
  query: Record<string, unknown>,
  defaults: { limit: number; maxLimit: number; maxOffset?: number },
): { limit: number; offset: number } {
  const parse = (raw: unknown, fallback: number, min: number, max: number, name: string) => {
    if (raw === undefined) return fallback;
    const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new AppError(422, `${name}: invalid integer bound`);
    }
    return value;
  };
  return {
    limit: parse(query.limit, defaults.limit, 1, defaults.maxLimit, 'limit'),
    offset: parse(query.offset, 0, 0, defaults.maxOffset ?? 2_147_483_647, 'offset'),
  };
}

export async function tokenCostDashboard(pool: Pool, query: Record<string, unknown>) {
  const window = resolveWindow(query);
  const params = [window.start, window.end];
  const dailyRows = await pool.query<{
    day: string;
    model_id: string;
    currency_code: string | null;
    runs: string | number;
    input_tokens: string | number;
    output_tokens: string | number;
    input_cost: string | number;
    output_cost: string | number;
  }>(
    `SELECT to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day,
            model_id,
            currency_code,
            COUNT(*) AS runs,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(input_cost), 0) AS input_cost,
            COALESCE(SUM(output_cost), 0) AS output_cost
       FROM skill_runs
      WHERE status = 'succeeded'
        AND model_id IS NOT NULL
        AND created_at >= $1 AND created_at < $2
      GROUP BY day, model_id, currency_code
      ORDER BY day, model_id`,
    params,
  );
  const daily = dailyRows.rows.map((row) => {
    const inputCost = Number(row.input_cost);
    const outputCost = Number(row.output_cost);
    return {
      date: String(row.day),
      model_id: row.model_id,
      currency_code: row.currency_code,
      runs: Number(row.runs),
      input_tokens: Number(row.input_tokens),
      output_tokens: Number(row.output_tokens),
      input_cost: inputCost,
      output_cost: outputCost,
      total_cost: inputCost + outputCost,
    };
  });

  const skillRows = await pool.query<{
    skill_id: string;
    currency_code: string | null;
    runs: string | number;
    input_tokens: string | number;
    output_tokens: string | number;
    input_cost: string | number;
    output_cost: string | number;
  }>(
    `SELECT skill_id,
            currency_code,
            COUNT(*) AS runs,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(input_cost), 0) AS input_cost,
            COALESCE(SUM(output_cost), 0) AS output_cost
       FROM skill_runs
      WHERE status = 'succeeded'
        AND model_id IS NOT NULL
        AND created_at >= $1 AND created_at < $2
      GROUP BY skill_id, currency_code
      ORDER BY skill_id`,
    params,
  );
  const bySkill = skillRows.rows.map((row) => ({
    skill_id: row.skill_id,
    currency_code: row.currency_code,
    runs: Number(row.runs),
    input_tokens: Number(row.input_tokens),
    output_tokens: Number(row.output_tokens),
    total_cost: Number(row.input_cost) + Number(row.output_cost),
  }));

  const failedRows = await pool.query<{ skill_id: string; failed_runs: string | number }>(
    `SELECT skill_id, COUNT(*) AS failed_runs
       FROM skill_runs
      WHERE status = 'failed'
        AND created_at >= $1 AND created_at < $2
      GROUP BY skill_id
      ORDER BY skill_id`,
    params,
  );
  const failedBySkill = failedRows.rows.map((row) => ({
    skill_id: row.skill_id,
    failed_runs: Number(row.failed_runs),
  }));

  return {
    window: { from: window.from, to: window.to },
    daily,
    by_skill: bySkill,
    failed_by_skill: failedBySkill,
    totals: {
      runs: daily.reduce((sum, row) => sum + row.runs, 0),
      input_tokens: daily.reduce((sum, row) => sum + row.input_tokens, 0),
      output_tokens: daily.reduce((sum, row) => sum + row.output_tokens, 0),
      failed_runs: failedBySkill.reduce((sum, row) => sum + row.failed_runs, 0),
    },
  };
}

export async function reviewWorkloadDashboard(pool: Pool, query: Record<string, unknown>) {
  const window = resolveWindow(query);
  const now = new Date();
  const candidateRows = await pool.query<{
    target_type: string;
    pending: string | number;
    oldest_at: Date | null;
  }>(
    `SELECT target_type, COUNT(*) AS pending, MIN(created_at) AS oldest_at
       FROM skill_candidates
      WHERE state = 'pending_review'
      GROUP BY target_type
      ORDER BY target_type`,
  );
  const candidateBacklog = candidateRows.rows.map((row) => ({
    target_type: row.target_type,
    pending: Number(row.pending),
    oldest_wait_seconds: row.oldest_at
      ? Math.trunc((now.getTime() - new Date(row.oldest_at).getTime()) / 1000)
      : null,
  }));

  const todoRows = await pool.query<{
    todo_type: string;
    open_total: string | number | null;
    overdue: string | number | null;
    escalated: string | number | null;
  }>(
    `SELECT todo_type,
            SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_total,
            SUM(CASE WHEN status = 'open' AND due_at < $1 THEN 1 ELSE 0 END) AS overdue,
            SUM(CASE WHEN status = 'escalated' THEN 1 ELSE 0 END) AS escalated
       FROM ops_todos
      WHERE status IN ('open', 'escalated')
      GROUP BY todo_type
      ORDER BY todo_type`,
    [now],
  );
  const todoBacklog = todoRows.rows.map((row) => ({
    todo_type: row.todo_type,
    open: Number(row.open_total ?? 0) - Number(row.overdue ?? 0),
    overdue: Number(row.overdue ?? 0),
    escalated: Number(row.escalated ?? 0),
  }));

  const decidedRows = await pool.query<{ state: string; decided: string | number }>(
    `SELECT state, COUNT(*) AS decided
       FROM skill_candidates
      WHERE reviewed_at IS NOT NULL
        AND reviewed_at >= $1 AND reviewed_at < $2
      GROUP BY state
      ORDER BY state`,
    [window.start, window.end],
  );
  const candidatesDecided = decidedRows.rows.map((row) => ({
    state: row.state,
    count: Number(row.decided),
  }));

  const resolvedRows = await pool.query<{ todo_type: string; resolved: string | number }>(
    `SELECT todo_type, COUNT(*) AS resolved
       FROM ops_todos
      WHERE status = 'resolved'
        AND resolved_at IS NOT NULL
        AND resolved_at >= $1 AND resolved_at < $2
      GROUP BY todo_type
      ORDER BY todo_type`,
    [window.start, window.end],
  );
  const todosResolved = resolvedRows.rows.map((row) => ({
    todo_type: row.todo_type,
    count: Number(row.resolved),
  }));

  return {
    window: { from: window.from, to: window.to },
    snapshot_at: now.toISOString(),
    backlog: {
      candidates: candidateBacklog,
      todos: todoBacklog,
      totals: {
        pending_candidates: candidateBacklog.reduce((sum, row) => sum + row.pending, 0),
        open_todos: todoBacklog.reduce((sum, row) => sum + row.open, 0),
        overdue_todos: todoBacklog.reduce((sum, row) => sum + row.overdue, 0),
        escalated_todos: todoBacklog.reduce((sum, row) => sum + row.escalated, 0),
      },
    },
    window_output: {
      candidates_decided: candidatesDecided,
      todos_resolved: todosResolved,
    },
  };
}

const YELLOW_TYPES = new Set([
  'law_review',
  'review_pwc_combo',
  'review_field_plan',
  'review_c1_recognition',
  'review_atom_batch',
  'review_c7_layer4',
]);

interface OpsTodoRow {
  todo_id: string;
  tenant_id: string;
  todo_type: string;
  entity_type: string;
  entity_id: string;
  status: string;
  assignee_role: string;
  due_at: Date;
  escalated_at: Date | null;
}

export async function listSlaTodos(pool: Pool, query: Record<string, unknown>) {
  const status = query.status === undefined ? 'open' : query.status;
  if (
    typeof status !== 'string' ||
    !['open', 'escalated', 'resolved', 'all'].includes(status)
  ) {
    throw new AppError(422, `unknown todo status: ${String(status)}`);
  }
  const config = await pool.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = 'sla.yellow_hours'`,
  );
  const yellowHours = Number(config.rows[0]?.value ?? 24);
  const params: unknown[] = [];
  let where = '';
  if (status !== 'all') {
    params.push(status);
    where = `WHERE status = $1`;
  }
  const rows = await pool.query<OpsTodoRow>(
    `SELECT todo_id, tenant_id, todo_type, entity_type, entity_id, status,
            assignee_role, due_at, escalated_at
       FROM ops_todos
       ${where}
      ORDER BY due_at ASC`,
    params,
  );
  const now = new Date();
  return rows.rows.map((row) => {
    const due = new Date(row.due_at);
    let state: string;
    if (row.status === 'resolved') state = 'resolved';
    else if (row.status === 'escalated' || due.getTime() <= now.getTime()) state = 'red';
    else if (
      YELLOW_TYPES.has(row.todo_type) &&
      now.getTime() >= due.getTime() - yellowHours * 3600 * 1000
    ) {
      state = 'yellow';
    } else state = 'green';
    return {
      todo_id: row.todo_id,
      tenant_id: row.tenant_id,
      todo_type: row.todo_type,
      entity_type: row.entity_type,
      entity_id: row.entity_id,
      status: row.status,
      assignee_role: row.assignee_role,
      due_at: due.toISOString(),
      escalated_at: row.escalated_at ? new Date(row.escalated_at).toISOString() : null,
      sla_state: state,
    };
  });
}

const MECHANISM_ACTIONS: Record<string, readonly string[]> = {
  config_center: ['config.update', 'config.rollback'],
  pws: ['pws.freeze', 'pws.refreeze', 'pws.revoke'],
  fcw: ['fcw.issued', 'fcw.revoke'],
  wordlist: ['wl.create', 'wl.update', 'wl.archive'],
  skill_prompt: ['skill_prompt.publish'],
};

const ACTION_TO_MECHANISM = Object.fromEntries(
  Object.entries(MECHANISM_ACTIONS).flatMap(([mechanism, actions]) =>
    actions.map((action) => [action, mechanism]),
  ),
);

const ROLLBACKABILITY: Record<string, [string, string]> = {
  'config.update': ['rollbackable', 'PUT /api/admin/config/{key}/rollback'],
  'config.rollback': ['rollbackable', 'PUT /api/admin/config/{key}/rollback'],
  'pws.freeze': ['revoke_reissue', 'POST /api/pws/{pws_id}/revoke 后走重冻'],
  'pws.refreeze': ['revoke_reissue', 'POST /api/pws/{pws_id}/revoke 后走重冻'],
  'pws.revoke': ['revoke_reissue', '按 Q32 作废后可重冻新版（E1.1 不追溯已发布）'],
  'fcw.issued': ['revoke_reissue', 'POST /api/admin/fcw/{final_id}/revoke'],
  'fcw.revoke': ['revoke_reissue', '复用走 E1.1 再发证（组装台「复用」预填）'],
  'wl.create': ['reedit_only', '词库无版本，PUT /api/admin/compliance-wordlist/{id} 再编辑'],
  'wl.update': ['reedit_only', '词库无版本，PUT /api/admin/compliance-wordlist/{id} 再编辑'],
  'wl.archive': ['reedit_only', '词库无版本，PUT /api/admin/compliance-wordlist/{id} 再编辑'],
  'skill_prompt.publish': ['no_surface', 'Prompt 版本回滚操作面随 design §3.1 乙 待裁'],
};

const ALL_LEDGER_ACTIONS = Object.keys(ACTION_TO_MECHANISM);

export async function listChangeLedger(pool: Pool, query: Record<string, unknown>) {
  const mechanism = typeof query.mechanism === 'string' && query.mechanism ? query.mechanism : null;
  const paging = parsePaging(query, { limit: 50, maxLimit: 200 });
  let actions: readonly string[];
  if (mechanism) {
    if (!(mechanism in MECHANISM_ACTIONS)) return { total: 0, items: [] };
    actions = MECHANISM_ACTIONS[mechanism]!;
  } else {
    actions = ALL_LEDGER_ACTIONS;
  }
  const params: unknown[] = [actions];
  const countResult = await pool.query<{ total: string | number }>(
    `SELECT COUNT(*) AS total FROM audit_logs WHERE action = ANY($1)`,
    params,
  );
  const rows = await pool.query<{
    id: string;
    tenant_id: string;
    action: string;
    entity_type: string;
    entity_id: string;
    actor_id: string | null;
    created_at: Date | null;
    detail: unknown;
  }>(
    `SELECT id, tenant_id, action, entity_type, entity_id, actor_id, created_at, detail
       FROM audit_logs
      WHERE action = ANY($1)
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [actions, paging.limit, paging.offset],
  );
  return {
    total: Number(countResult.rows[0]?.total ?? 0),
    items: rows.rows.map((row) => {
      const [rollbackability, opsSurface] = ROLLBACKABILITY[row.action] ?? ['unknown', ''];
      return {
        id: row.id,
        tenant_id: row.tenant_id,
        action: row.action,
        mechanism: ACTION_TO_MECHANISM[row.action] ?? 'unknown',
        entity_type: row.entity_type,
        entity_id: row.entity_id,
        actor_id: row.actor_id,
        created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
        rollbackability,
        ops_surface: opsSurface,
        detail: row.detail ?? {},
      };
    }),
  };
}

export interface SkillRunRow {
  run_id: string;
  skill_id: string;
  wf_id: string | null;
  tenant_id: string | null;
  product_space_id: string | null;
  intake_id: string | null;
  status: string;
  source: string;
  input: unknown;
  output: unknown;
  input_tokens: number | null;
  output_tokens: number | null;
  confidence: number | null;
  error: string | null;
  created_by: string | null;
  created_at: Date | string | null;
}

export interface SkillCandidateRow {
  candidate_id: string;
  run_id: string;
  candidate_index: number;
  skill_id: string;
  wf_id: string;
  tenant_id: string | null;
  product_space_id: string | null;
  intake_id: string | null;
  target_type: string;
  payload: unknown;
  state: string;
  applied_refs: unknown;
  human_modified: boolean;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | string | null;
  created_at: Date | string | null;
}

export function skillRunView(row: SkillRunRow) {
  return {
    run_id: row.run_id,
    skill_id: row.skill_id,
    wf_id: row.wf_id,
    tenant_id: row.tenant_id,
    product_space_id: row.product_space_id,
    intake_id: row.intake_id,
    status: row.status,
    source: row.source,
    input: row.input,
    output: row.output,
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
    confidence: row.confidence === null ? null : Number(row.confidence),
    error: row.error,
    created_by: row.created_by,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
  };
}

export function skillCandidateView(row: SkillCandidateRow) {
  return {
    candidate_id: row.candidate_id,
    run_id: row.run_id,
    candidate_index: row.candidate_index,
    skill_id: row.skill_id,
    wf_id: row.wf_id,
    tenant_id: row.tenant_id,
    product_space_id: row.product_space_id,
    intake_id: row.intake_id,
    target_type: row.target_type,
    payload: row.payload,
    state: row.state,
    applied_refs: row.applied_refs,
    human_modified: row.human_modified,
    review_note: row.review_note,
    reviewed_by: row.reviewed_by,
    reviewed_at: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : null,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
  };
}

const SKILL_RUN_COLUMNS = `run_id, skill_id, wf_id, tenant_id, product_space_id, intake_id,
  status, source, input, output, input_tokens, output_tokens, confidence, error,
  created_by, created_at`;

const SKILL_CANDIDATE_COLUMNS = `candidate_id, run_id, candidate_index, skill_id, wf_id,
  tenant_id, product_space_id, intake_id, target_type, payload, state, applied_refs,
  human_modified, review_note, reviewed_by, reviewed_at, created_at`;

export async function listSkillRuns(pool: Pool, query: Record<string, unknown>) {
  const where: string[] = [];
  const params: unknown[] = [];
  for (const key of ['product_space_id', 'intake_id', 'status'] as const) {
    const value = query[key];
    if (typeof value === 'string' && value) {
      params.push(value);
      where.push(`${key} = $${params.length}`);
    }
  }
  params.push(100);
  const rows = await pool.query<SkillRunRow>(
    `SELECT ${SKILL_RUN_COLUMNS} FROM skill_runs
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY created_at DESC, run_id DESC
     LIMIT $${params.length}`,
    params,
  );
  return { runs: rows.rows.map(skillRunView) };
}

export async function getSkillRun(pool: Pool, runId: string) {
  const result = await pool.query<SkillRunRow>(
    `SELECT ${SKILL_RUN_COLUMNS} FROM skill_runs WHERE run_id = $1`,
    [runId],
  );
  if (result.rows.length === 0) throw new AppError(404, 'skill run not found');
  return skillRunView(result.rows[0]!);
}

export async function listSkillCandidates(pool: Pool, query: Record<string, unknown>) {
  const where: string[] = [];
  const params: unknown[] = [];
  for (const key of ['product_space_id', 'intake_id', 'state'] as const) {
    const value = query[key];
    if (typeof value === 'string' && value) {
      params.push(value);
      where.push(`${key} = $${params.length}`);
    }
  }
  params.push(100);
  const rows = await pool.query<SkillCandidateRow>(
    `SELECT ${SKILL_CANDIDATE_COLUMNS} FROM skill_candidates
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY created_at ASC, candidate_id ASC
     LIMIT $${params.length}`,
    params,
  );
  return { candidates: rows.rows.map(skillCandidateView) };
}
