import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import type { Actor } from './config_center.js';
import { readActiveSheetRows } from './effects/excel_io.js';

export const METRIC_COUNTERS = ['plays', 'likes', 'comments', 'shares', 'inquiries', 'conversions'] as const;
export const METRIC_RATE_KEYS = ['read_rate'] as const;
export const METRIC_KEYS = [...METRIC_COUNTERS, ...METRIC_RATE_KEYS] as readonly string[];
export const HEADER_COLUMNS = [
  'platform_post_id',
  'captured_at',
  ...METRIC_COUNTERS,
  ...METRIC_RATE_KEYS,
] as const;
export const CUSTOMER_BACKFILL_SOURCE = 'customer-backfill';

export interface EffectRecordInput {
  content_id: string;
  platform_post_id: string;
  captured_at: unknown;
  metrics?: unknown;
}

export interface NormalizedRecord {
  content_id: string;
  platform_post_id: string;
  captured_at: Date;
  metrics: Record<string, unknown> | null;
}

export interface EffectValidationErrorShape {
  index: number;
  field: string;
  message: string;
}

export class EffectValidationError extends Error {
  constructor(
    public readonly index: number,
    public readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = 'EffectValidationError';
  }
}

export class CsvValidationError extends Error {
  constructor(public readonly errors: Array<Record<string, unknown>>) {
    super(`CSV validation failed with ${errors.length} error(s)`);
    this.name = 'CsvValidationError';
  }
}

export interface ParsedUpload {
  records: EffectRecordInput[];
  rows: Array<{
    index: number;
    line: number;
    platform_post_id: string;
    captured_at: string;
  }>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeMetrics(index: number, raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;
  if (!isPlainObject(raw)) {
    throw new EffectValidationError(index, 'metrics', 'metrics must be an object');
  }
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!METRIC_KEYS.includes(key)) {
      throw new EffectValidationError(index, `metrics.${key}`, 'unknown metric key');
    }
    if (value === null) continue;
    if (
      (METRIC_COUNTERS as readonly string[]).includes(key)
      && (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    ) {
      throw new EffectValidationError(
        index,
        `metrics.${key}`,
        'counter must be a non-negative integer',
      );
    }
    if (
      (METRIC_RATE_KEYS as readonly string[]).includes(key)
      && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
    ) {
      throw new EffectValidationError(
        index,
        `metrics.${key}`,
        'rate must be a number in [0, 1]',
      );
    }
    normalized[key] = value;
  }
  return Object.keys(normalized).length ? normalized : null;
}

const TZ_SUFFIX_RE = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;
const NUMERIC_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseTimestamp(
  raw: unknown,
): { date: Date; iso: string } | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  if (!TZ_SUFFIX_RE.test(value)) return null;
  const normalized = value.endsWith('Z') || value.endsWith('z')
    ? `${value.slice(0, -1)}+00:00`
    : value;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return null;
  return { date, iso: normalized };
}

export function validateRecord(index: number, rec: EffectRecordInput): NormalizedRecord {
  const contentId = typeof rec.content_id === 'string' ? rec.content_id.trim() : '';
  if (!contentId) {
    throw new EffectValidationError(index, 'content_id', 'content_id is required');
  }
  const postId = typeof rec.platform_post_id === 'string' ? rec.platform_post_id.trim() : '';
  if (!postId) {
    throw new EffectValidationError(index, 'platform_post_id', 'platform_post_id is required');
  }
  if (typeof rec.captured_at !== 'string' || !rec.captured_at.trim()) {
    throw new EffectValidationError(index, 'captured_at', 'captured_at is required');
  }
  if (!TZ_SUFFIX_RE.test(rec.captured_at.trim())) {
    throw new EffectValidationError(index, 'captured_at', 'captured_at must include a timezone');
  }
  const parsed = parseTimestamp(rec.captured_at);
  if (!parsed) {
    throw new EffectValidationError(index, 'captured_at', 'captured_at must be an ISO 8601 timestamp');
  }
  const metrics = normalizeMetrics(index, rec.metrics);
  return {
    content_id: contentId,
    platform_post_id: postId,
    captured_at: parsed.date,
    metrics,
  };
}

export function normalizeRecords(records: EffectRecordInput[]): NormalizedRecord[] {
  const normalized: NormalizedRecord[] = [];
  const seen = new Set<string>();
  records.forEach((rec, index) => {
    const item = validateRecord(index, rec);
    const key = `${item.content_id}|${item.captured_at.getTime()}`;
    if (seen.has(key)) {
      throw new EffectValidationError(
        index,
        'captured_at',
        'duplicate content_id + captured_at within batch',
      );
    }
    seen.add(key);
    normalized.push(item);
  });
  return normalized;
}

interface ContentTargetRow {
  content_id: string;
  tenant_id: string;
  status: string;
}

async function inTx<T>(pool: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function resolveContents(
  client: PoolClient,
  externalIds: string[],
  tenantId: string | null,
): Promise<Map<string, ContentTargetRow>> {
  const params: unknown[] = [externalIds];
  let sql = `SELECT content_id, tenant_id, status FROM content_products
              WHERE content_id = ANY($1)`;
  if (tenantId !== null) {
    params.push(tenantId);
    sql += ` AND tenant_id = $2`;
  }
  const result = await client.query<ContentTargetRow>(sql, params);
  const map = new Map<string, ContentTargetRow>();
  for (const row of result.rows) {
    if (row.status !== 'discarded') map.set(row.content_id, row);
  }
  return map;
}

async function applyClaimFallback(
  client: PoolClient,
  contentMap: Map<string, ContentTargetRow>,
  externalIds: string[],
): Promise<void> {
  const missing = externalIds.filter((id) => !contentMap.has(id));
  if (missing.length === 0) return;
  const claims = await client.query<{ external_content_id: string; content_id: string }>(
    `SELECT external_content_id, content_id FROM effect_claims
      WHERE external_content_id = ANY($1)`,
    [missing],
  );
  if (claims.rows.length === 0) return;
  const targetIds = [...new Set(claims.rows.map((row) => row.content_id))];
  const targets = await resolveContents(client, targetIds, null);
  for (const claim of claims.rows) {
    const target = targets.get(claim.content_id);
    if (target) contentMap.set(claim.external_content_id, target);
  }
}

async function persistRecords(
  client: PoolClient,
  input: {
    source: string;
    normalized: NormalizedRecord[];
    contentMap: Map<string, ContentTargetRow>;
    receivedBy: string | null;
    now: Date;
  },
): Promise<{ received: number; matched: number; orphan: number; upserted: number }> {
  const externalIds = [...new Set(input.normalized.map((item) => item.content_id))];
  const existing = await client.query<{
    record_id: string;
    external_content_id: string;
    captured_at: Date;
  }>(
    `SELECT record_id, external_content_id, captured_at FROM effect_records
      WHERE external_content_id = ANY($1)`,
    [externalIds],
  );
  const existingMap = new Map(
    existing.rows.map((row) => [
      `${row.external_content_id}|${new Date(row.captured_at).getTime()}`,
      row.record_id,
    ]),
  );
  let matched = 0;
  let orphan = 0;
  let upserted = 0;
  for (const item of input.normalized) {
    const content = input.contentMap.get(item.content_id);
    const matchedContentId = content ? content.content_id : null;
    const tenantId = content ? content.tenant_id : null;
    const status = content ? 'matched' : 'orphan';
    const key = `${item.content_id}|${item.captured_at.getTime()}`;
    const existingId = existingMap.get(key);
    const metricsJson = item.metrics === null ? null : JSON.stringify(item.metrics);
    if (existingId) {
      await client.query(
        `UPDATE effect_records
            SET source = $2, platform_post_id = $3, metrics = $4::jsonb,
                matched_content_id = $5, tenant_id = $6, status = $7,
                received_by = $8, updated_at = $9
          WHERE record_id = $1`,
        [
          existingId,
          input.source,
          item.platform_post_id,
          metricsJson,
          matchedContentId,
          tenantId,
          status,
          input.receivedBy,
          input.now,
        ],
      );
      upserted += 1;
    } else {
      await client.query(
        `INSERT INTO effect_records
           (record_id, source, external_content_id, matched_content_id, tenant_id,
            platform_post_id, captured_at, metrics, status, received_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)`,
        [
          randomUUID(),
          input.source,
          item.content_id,
          matchedContentId,
          tenantId,
          item.platform_post_id,
          item.captured_at,
          metricsJson,
          status,
          input.receivedBy,
          input.now,
        ],
      );
    }
    if (content) matched += 1;
    else orphan += 1;
  }
  return {
    received: input.normalized.length,
    matched,
    orphan,
    upserted,
  };
}

function buildAuditIdentity(
  callerActor: Actor,
  callerVia: CredentialVia,
  declared: Actor,
): {
  actorId: string;
  actorRoles: string[];
  via: CredentialVia;
  extra: Record<string, unknown>;
} {
  const same =
    callerActor.id === declared.id
    && callerActor.roles.length === declared.roles.length
    && callerActor.roles.every((role, idx) => role === declared.roles[idx]);
  return {
    actorId: callerActor.id,
    actorRoles: callerActor.roles,
    via: callerVia,
    extra: same ? {} : { declared_actor: { id: declared.id, roles: declared.roles } },
  };
}

export async function ingestEffects(
  pool: Pool,
  input: {
    source: string;
    records: EffectRecordInput[];
    keyId: string;
    receivedBy: string;
    actorId: string;
    via: CredentialVia;
  },
) {
  const source = input.source.trim();
  if (!source) {
    throw new EffectValidationError(-1, 'source', 'source is required');
  }
  const normalized = normalizeRecords(input.records);
  const externalIds = [...new Set(normalized.map((item) => item.content_id))];
  return inTx(pool, async (client) => {
    const contentMap = await resolveContents(client, externalIds, null);
    await applyClaimFallback(client, contentMap, externalIds);
    const receipt = await persistRecords(client, {
      source,
      normalized,
      contentMap,
      receivedBy: input.receivedBy,
      now: new Date(),
    });
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: input.actorId,
      actorRoles: [],
      action: 'effect.batch_received',
      entityType: 'effect_batch',
      entityId: randomUUID(),
      detail: { source, ...receipt },
      via: input.via,
    });
    return receipt;
  });
}

export async function ingestCustomerBackfill(
  pool: Pool,
  body: {
    tenant_id: string;
    records: EffectRecordInput[];
    actor: Actor;
  },
  caller: { actor: Actor; via: 'client_key' | 'staff_token' | 'declared' },
) {
  const tenantId = body.tenant_id.trim();
  if (!tenantId) {
    throw new EffectValidationError(-1, 'tenant_id', 'tenant_id is required');
  }
  const normalized = normalizeRecords(body.records);
  const externalIds = [...new Set(normalized.map((item) => item.content_id))];
  return inTx(pool, async (client) => {
    const contentMap = await resolveContents(client, externalIds, tenantId);
    normalized.forEach((item, index) => {
      if (!contentMap.has(item.content_id)) {
        throw new EffectValidationError(
          index,
          'content_id',
          'content_id not found for this tenant or content discarded',
        );
      }
    });
    const receipt = await persistRecords(client, {
      source: CUSTOMER_BACKFILL_SOURCE,
      normalized,
      contentMap,
      receivedBy: body.actor.id,
      now: new Date(),
    });
    const owners = new Set([...contentMap.values()].map((row) => row.tenant_id));
    if (owners.size !== 1) {
      throw new AppError(500, 'customer backfill batch must resolve to exactly one tenant');
    }
    const derivedTenant = [...owners][0]!;
    const identity = buildAuditIdentity(caller.actor, caller.via, body.actor);
    await appendAudit(client, {
      tenantId: derivedTenant,
      actorId: identity.actorId,
      actorRoles: identity.actorRoles,
      action: 'effect.customer_backfilled',
      entityType: 'effect_batch',
      entityId: randomUUID(),
      detail: { ...receipt, ...identity.extra },
      via: identity.via,
    });
    return receipt;
  });
}

function parseCounter(
  raw: string,
  column: string,
  errors: Array<Record<string, unknown>>,
  index: number,
  line: number,
): number | null {
  const value = raw.trim();
  if (value === '') return null;
  if (!/^\d+$/.test(value)) {
    errors.push({
      index,
      line,
      field: `metrics.${column}`,
      message: 'counter must be a non-negative integer',
    });
    return null;
  }
  return Number.parseInt(value, 10);
}

function parseRate(
  raw: string,
  errors: Array<Record<string, unknown>>,
  index: number,
  line: number,
): number | null {
  const value = raw.trim();
  if (value === '') return null;
  const rate = NUMERIC_RE.test(value) ? Number(value) : Number.NaN;
  if (!(rate >= 0 && rate <= 1)) {
    errors.push({
      index,
      line,
      field: 'metrics.read_rate',
      message: 'read_rate must be a number in [0, 1]',
    });
    return null;
  }
  return rate;
}

function parseCsvCapturedAt(
  raw: string,
  errors: Array<Record<string, unknown>>,
  index: number,
  line: number,
): { date: Date; iso: string } | null {
  const value = raw.trim();
  if (!value) {
    errors.push({
      index,
      line,
      field: 'captured_at',
      message: 'captured_at is required',
    });
    return null;
  }
  if (!TZ_SUFFIX_RE.test(value)) {
    // Date-only or naive datetime: either way tz is required by the contract.
    const naiveLike = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/.test(value);
    if (naiveLike) {
      const parsedNaive = new Date(value);
      if (!Number.isNaN(parsedNaive.getTime()) || /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        errors.push({
          index,
          line,
          field: 'captured_at',
          message: 'captured_at must include a timezone (use Z or ±HH:MM)',
        });
        return null;
      }
    }
    errors.push({
      index,
      line,
      field: 'captured_at',
      message: 'captured_at must be an ISO 8601 timestamp',
    });
    return null;
  }
  const parsed = parseTimestamp(value);
  if (!parsed) {
    errors.push({
      index,
      line,
      field: 'captured_at',
      message: 'captured_at must be an ISO 8601 timestamp',
    });
    return null;
  }
  return parsed;
}

export function parseBackfillTable(
  contentId: string,
  header: string[],
  rows: Array<{ line: number; cells: string[] }>,
  maxRows: number,
): ParsedUpload {
  const errors: Array<Record<string, unknown>> = [];
  const colIndex = new Map<string, number>();
  header.forEach((name, pos) => {
    if (colIndex.has(name)) {
      errors.push({
        index: -1,
        line: 1,
        field: 'header',
        message: `duplicate header column: ${name}`,
      });
    } else if ((HEADER_COLUMNS as readonly string[]).includes(name)) {
      colIndex.set(name, pos);
    } else {
      errors.push({
        index: -1,
        line: 1,
        field: 'header',
        message: `unknown header column: ${name}`,
      });
    }
  });
  const missing = HEADER_COLUMNS.filter((column) => !colIndex.has(column));
  if (missing.length) {
    errors.push({
      index: -1,
      line: 1,
      field: 'header',
      message: `missing header columns: ${missing.join(',')}`,
    });
  }
  if (errors.length) throw new CsvValidationError(errors);

  const cell = (row: string[], column: string): string => {
    const pos = colIndex.get(column)!;
    return pos < row.length ? (row[pos] ?? '') : '';
  };
  const records: EffectRecordInput[] = [];
  const rowsMeta: ParsedUpload['rows'] = [];
  let dataIndex = -1;
  for (const { line, cells: rawRow } of rows) {
    if (!rawRow.some((cellValue) => cellValue.trim())) continue;
    dataIndex += 1;
    if (dataIndex >= maxRows) {
      throw new CsvValidationError([
        {
          index: dataIndex,
          line,
          field: 'rows',
          message: `too many rows (limit ${maxRows})`,
        },
      ]);
    }
    if (rawRow.length !== HEADER_COLUMNS.length) {
      errors.push({
        index: dataIndex,
        line,
        field: 'columns',
        message: `expected ${HEADER_COLUMNS.length} columns, got ${rawRow.length}`,
      });
      continue;
    }
    const postId = cell(rawRow, 'platform_post_id').trim();
    if (!postId) {
      errors.push({
        index: dataIndex,
        line,
        field: 'platform_post_id',
        message: 'platform_post_id is required',
      });
    }
    const capturedAt = parseCsvCapturedAt(
      cell(rawRow, 'captured_at'),
      errors,
      dataIndex,
      line,
    );
    const metrics: Record<string, unknown> = {};
    for (const column of METRIC_COUNTERS) {
      const parsed = parseCounter(cell(rawRow, column), column, errors, dataIndex, line);
      if (parsed !== null) metrics[column] = parsed;
    }
    for (const column of METRIC_RATE_KEYS) {
      const rate = parseRate(cell(rawRow, column), errors, dataIndex, line);
      if (rate !== null) metrics[column] = rate;
    }
    if (postId && capturedAt) {
      records.push({
        content_id: contentId,
        platform_post_id: postId,
        captured_at: capturedAt.iso,
        metrics: Object.keys(metrics).length ? metrics : null,
      });
      rowsMeta.push({
        index: dataIndex,
        line,
        platform_post_id: postId,
        captured_at: capturedAt.iso,
      });
    }
  }
  if (dataIndex < 0) {
    errors.push({ index: -1, line: 1, field: 'rows', message: 'no data rows' });
  }
  if (errors.length) throw new CsvValidationError(errors);
  return { records, rows: rowsMeta };
}

function parseCsvRows(text: string): Array<{ line: number; cells: string[] }> {
  const rows: Array<{ line: number; cells: string[] }> = [];
  let index = 0;
  let line = 1;
  let inQuotes = false;
  let field = '';
  let currentRow: string[] = [];
  const pushRow = () => {
    currentRow.push(field);
    rows.push({ line, cells: currentRow });
    currentRow = [];
    field = '';
  };
  while (index < text.length) {
    const ch = text[index]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
        } else {
          inQuotes = false;
          index += 1;
        }
      } else {
        if (ch === '\n') line += 1;
        field += ch;
        index += 1;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      index += 1;
    } else if (ch === ',') {
      currentRow.push(field);
      field = '';
      index += 1;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[index + 1] === '\n') index += 2;
      else index += 1;
      pushRow();
      line += 1;
    } else {
      field += ch;
      index += 1;
    }
  }
  if (field !== '' || currentRow.length > 0) {
    pushRow();
  }
  return rows;
}

export function parseBackfillCsv(contentId: string, text: string, maxRows: number): ParsedUpload {
  if (!text || !text.trim()) {
    throw new CsvValidationError([
      { index: -1, line: 1, field: 'csv', message: 'CSV is empty' },
    ]);
  }
  const stripped = text.startsWith('\ufeff') ? text.slice(1) : text;
  const parsedRows = parseCsvRows(stripped);
  if (parsedRows.length === 0) {
    throw new CsvValidationError([
      { index: -1, line: 1, field: 'header', message: 'missing header row' },
    ]);
  }
  const header = parsedRows[0]!.cells.map((cell) => cell.trim());
  return parseBackfillTable(contentId, header, parsedRows.slice(1), maxRows);
}

export async function parseBackfillExcel(
  contentId: string,
  payload: Buffer,
  maxRows: number,
): Promise<ParsedUpload> {
  if (!payload || payload.length === 0) {
    throw new CsvValidationError([
      { index: -1, line: 1, field: 'file', message: 'workbook is empty' },
    ]);
  }
  let sheet: { sheetName: string; rows: string[][] };
  try {
    sheet = await readActiveSheetRows(payload, HEADER_COLUMNS.length);
  } catch {
    throw new CsvValidationError([
      {
        index: -1,
        line: 1,
        field: 'file',
        message: 'invalid .xlsx workbook (only modern .xlsx is supported)',
      },
    ]);
  }
  if (!sheet.rows.length) {
    throw new CsvValidationError([
      { index: -1, line: 1, field: 'file', message: 'workbook is empty' },
    ]);
  }
  let width = sheet.rows[0]!.length;
  while (width > 0 && (sheet.rows[0]![width - 1] ?? '').trim() === '') width -= 1;
  const headerRaw = sheet.rows[0]!.slice(0, width);
  if (!headerRaw.some((cell) => cell.trim())) {
    throw new CsvValidationError([
      { index: -1, line: 1, field: 'header', message: 'missing header row' },
    ]);
  }
  const header = headerRaw.map((cell) => cell.trim());
  const rows = sheet.rows.slice(1).map((cells, idx) => ({ line: idx + 2, cells }));
  return parseBackfillTable(contentId, header, rows, maxRows);
}

export function decodeBase64Strict(value: string): Buffer {
  if (!value || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new CsvValidationError([
      { index: -1, line: 1, field: 'file', message: 'content_base64 is not valid base64' },
    ]);
  }
  return Buffer.from(value, 'base64');
}

export async function ingestCustomerBackfillUpload(
  pool: Pool,
  body: {
    tenant_id: string;
    content_id: string;
    csv: string;
    filename?: string | null | undefined;
    actor: Actor;
  },
  maxRows: number,
  caller: { actor: Actor; via: 'client_key' | 'staff_token' | 'declared' },
) {
  const parsed = parseBackfillCsv(body.content_id, body.csv, maxRows);
  const receipt = await ingestCustomerBackfill(
    pool,
    {
      tenant_id: body.tenant_id,
      records: parsed.records,
      actor: body.actor,
    },
    caller,
  );
  return { ...receipt, filename: body.filename ?? null, rows: parsed.rows };
}

export async function ingestCustomerBackfillExcel(
  pool: Pool,
  body: {
    tenant_id: string;
    content_id: string;
    content_base64: string;
    filename?: string | null | undefined;
    actor: Actor;
  },
  maxRows: number,
  caller: { actor: Actor; via: 'client_key' | 'staff_token' | 'declared' },
) {
  const payload = decodeBase64Strict(body.content_base64);
  const parsed = await parseBackfillExcel(body.content_id, payload, maxRows);
  const receipt = await ingestCustomerBackfill(
    pool,
    {
      tenant_id: body.tenant_id,
      records: parsed.records,
      actor: body.actor,
    },
    caller,
  );
  return { ...receipt, filename: body.filename ?? null, rows: parsed.rows };
}
