import type { Pool } from 'pg';

import { AppError } from '../errors.js';

const ANALYTICS_SCAN_LIMIT = 10000;
const ANALYTICS_TOP_CONTENTS = 50;
const METRIC_COUNTERS = ['plays', 'likes', 'comments', 'shares', 'inquiries', 'conversions'] as const;
const DAY_MS = 24 * 3600 * 1000;

function parseDateOnly(raw: unknown, name: string): Date | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new AppError(422, `${name}: invalid date`);
  }
  const [year, month, day] = raw.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month! - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new AppError(422, `${name}: invalid date`);
  }
  return date;
}

function emptyCounters(): Record<string, number> {
  return Object.fromEntries(METRIC_COUNTERS.map((key) => [key, 0]));
}

function numericMetric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export async function getCustomerEffectAnalytics(pool: Pool, query: Record<string, unknown>) {
  const tenantId = query.tenant_id;
  if (typeof tenantId !== 'string' || !tenantId) {
    throw new AppError(422, 'tenant_id: required');
  }
  const dateFrom = parseDateOnly(query.date_from, 'date_from');
  const dateTo = parseDateOnly(query.date_to, 'date_to');
  if (dateFrom && dateTo && dateFrom.getTime() > dateTo.getTime()) {
    throw new AppError(422, 'date_from must be on or before date_to');
  }
  const capturedFrom = dateFrom;
  const capturedToExclusive = dateTo ? new Date(dateTo.getTime() + DAY_MS) : null;
  const where = ["status = 'matched'", 'tenant_id = $1'];
  const params: unknown[] = [tenantId];
  if (capturedFrom) {
    params.push(capturedFrom);
    where.push(`captured_at >= $${params.length}`);
  }
  if (capturedToExclusive) {
    params.push(capturedToExclusive);
    where.push(`captured_at < $${params.length}`);
  }
  const result = await pool.query<{
    matched_content_id: string | null;
    captured_at: Date;
    metrics: Record<string, unknown> | null;
  }>(
    `SELECT matched_content_id, captured_at, metrics
       FROM effect_records
      WHERE ${where.join(' AND ')}
      ORDER BY captured_at ASC
      LIMIT ${ANALYTICS_SCAN_LIMIT + 1}`,
    params,
  );
  const truncated = result.rows.length > ANALYTICS_SCAN_LIMIT;
  const rows = result.rows.slice(0, ANALYTICS_SCAN_LIMIT);
  const totals = emptyCounters();
  let rateSum = 0;
  let rateCount = 0;
  const perContent = new Map<string | null, { content_id: string | null; records: number; metrics: Record<string, number> }>();
  let capturedMin: Date | null = null;
  let capturedMax: Date | null = null;
  for (const row of rows) {
    const metrics = row.metrics ?? {};
    for (const key of METRIC_COUNTERS) {
      const value = numericMetric(metrics[key]);
      if (value !== null) totals[key]! += value;
    }
    const readRate = numericMetric(metrics.read_rate);
    if (readRate !== null) {
      rateSum += readRate;
      rateCount += 1;
    }
    const contentId = row.matched_content_id;
    let bucket = perContent.get(contentId);
    if (!bucket) {
      bucket = { content_id: contentId, records: 0, metrics: emptyCounters() };
      perContent.set(contentId, bucket);
    }
    bucket.records += 1;
    for (const key of METRIC_COUNTERS) {
      const value = numericMetric(metrics[key]);
      if (value !== null) bucket.metrics[key]! += value;
    }
    const captured = new Date(row.captured_at);
    if (capturedMin === null || captured < capturedMin) capturedMin = captured;
    if (capturedMax === null || captured > capturedMax) capturedMax = captured;
  }
  const byContent = [...perContent.values()]
    .sort((a, b) => {
      if (a.metrics.plays !== b.metrics.plays) return b.metrics.plays! - a.metrics.plays!;
      if (a.records !== b.records) return b.records - a.records;
      const aText = String(a.content_id);
      const bText = String(b.content_id);
      return aText < bText ? -1 : aText > bText ? 1 : 0;
    })
    .slice(0, ANALYTICS_TOP_CONTENTS);
  return {
    tenant_id: tenantId,
    records_total: rows.length,
    contents_covered: perContent.size,
    metrics_totals: totals,
    read_rate_avg: rateCount > 0 ? Number((rateSum / rateCount).toFixed(4)) : null,
    read_rate_samples: rateCount,
    captured_from: capturedMin ? capturedMin.toISOString() : null,
    captured_to: capturedMax ? capturedMax.toISOString() : null,
    by_content: byContent,
    truncated,
    scan_limit: ANALYTICS_SCAN_LIMIT,
  };
}