import type { Pool } from 'pg';

import { AppError } from '../errors.js';

export const WINDOW_DEFAULT_DAYS = 30;

export type GoalHealth = 'no_data' | 'unconfigured' | 'below' | 'within' | 'above';

export function goalMixHealth(
  count: number,
  total: number,
  ratioMin: number | null,
  ratioMax: number | null,
): GoalHealth {
  if (total <= 0) return 'no_data';
  if (ratioMin === null && ratioMax === null) return 'unconfigured';
  const actual = count / total;
  if (ratioMax !== null && actual > ratioMax + 1e-9) return 'above';
  if (ratioMin !== null && actual < ratioMin - 1e-9) return 'below';
  return 'within';
}

export function parseDateParam(value: unknown, name: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError(422, `${name} must be an ISO date`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new AppError(422, `${name} must be an ISO date`);
  }
  return value;
}

export function windowBounds(
  dateFrom: string | null,
  dateTo: string | null,
  today = new Date(),
): { start: Date; end: Date; from: string; to: string; days: number } {
  const todayIso = today.toISOString().slice(0, 10);
  const defaultFrom = new Date(today.getTime() - (WINDOW_DEFAULT_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  const finalFrom = dateFrom ?? defaultFrom;
  const finalTo = dateTo ?? todayIso;
  if (finalFrom > finalTo) throw new AppError(422, 'date_from must be on or before date_to');
  const start = new Date(`${finalFrom}T00:00:00.000Z`);
  const end = new Date(new Date(`${finalTo}T00:00:00.000Z`).getTime() + 86_400_000);
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000);
  return { start, end, from: finalFrom, to: finalTo, days };
}

export async function goalMixSummary(
  pool: Pool,
  input: {
    tenant_id: string;
    product_space_id: string | null;
    date_from: string | null;
    date_to: string | null;
  },
) {
  const { start, end, from, to, days } = windowBounds(input.date_from, input.date_to);

  const params: unknown[] = [input.tenant_id, start, end];
  let sql = `SELECT goal, count(*)::int AS count
               FROM final_content_whitelists
              WHERE tenant_id = $1
                AND publish_status = 'published'
                AND created_at >= $2
                AND created_at < $3`;
  if (input.product_space_id) {
    params.push(input.product_space_id);
    sql += ` AND product_space_id = $4`;
  }
  sql += ` GROUP BY goal`;
  const countResult = await pool.query<{ goal: string; count: number }>(sql, params);
  const counts = new Map<string, number>();
  for (const row of countResult.rows) counts.set(row.goal, Number(row.count));

  const goalsResult = await pool.query<{
    code: string;
    ratio_min: number | null;
    ratio_max: number | null;
  }>(`SELECT code, ratio_min, ratio_max FROM content_goals WHERE status = 'active' ORDER BY code`);

  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  const rows = goalsResult.rows.map((goal) => {
    const count = counts.get(goal.code) ?? 0;
    const health = goalMixHealth(count, total, goal.ratio_min, goal.ratio_max);
    return {
      code: goal.code,
      count,
      actual_ratio: total ? Number((count / total).toFixed(6)) : 0.0,
      ratio_min: goal.ratio_min,
      ratio_max: goal.ratio_max,
      health,
    };
  });

  const alerts = rows
    .filter((row) => row.health === 'above' || row.health === 'below')
    .map((row) => ({
      code: row.code,
      health: row.health,
      actual_ratio: row.actual_ratio,
      bound: row.health === 'above' ? row.ratio_max : row.ratio_min,
    }));

  const mappedTotal = goalsResult.rows.reduce((sum, goal) => sum + (counts.get(goal.code) ?? 0), 0);
  return {
    window: { date_from: from, date_to: to, days },
    tenant_id: input.tenant_id,
    product_space_id: input.product_space_id,
    total,
    unmapped_count: Math.max(total - mappedTotal, 0),
    goals: rows,
    alerts,
  };
}
