import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import type { Actor } from './config_center.js';

export const SEGMENT_TYPES = ['hook', 'intro', 'body', 'climax', 'ending', 'cta'] as const;
export const OBJECT_SOURCES = ['upload', 'agnes', 'transcode'] as const;

export interface SegmentInput {
  seq?: number | null | undefined;
  start_ms?: number | null | undefined;
  end_ms?: number | null | undefined;
  type?: string | null | undefined;
  source_leaf?: string | null | undefined;
  text?: string | null | undefined;
}

interface SegmentRow {
  segment_id: string;
  content_id: string;
  seq: number;
  start_ms: number | null;
  end_ms: number | null;
  type: string;
  source_leaf: string | null;
  text: string;
  created_by: string | null;
  created_at: Date;
  updated_by: string | null;
  updated_at: Date | null;
}

interface ObjectRow {
  object_id: string;
  content_id: string;
  bucket: string;
  object_key: string;
  size_bytes: number | null;
  content_type: string | null;
  source: string;
  created_by: string | null;
  created_at: Date;
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function segmentView(row: SegmentRow) {
  return {
    segment_id: row.segment_id,
    content_id: row.content_id,
    seq: row.seq,
    start_ms: row.start_ms,
    end_ms: row.end_ms,
    type: row.type,
    source_leaf: row.source_leaf,
    text: row.text,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    updated_by: row.updated_by,
    updated_at: iso(row.updated_at),
  };
}

export function objectView(row: ObjectRow) {
  return {
    object_id: row.object_id,
    content_id: row.content_id,
    bucket: row.bucket,
    object_key: row.object_key,
    size_bytes: row.size_bytes,
    content_type: row.content_type,
    source: row.source,
    created_by: row.created_by,
    created_at: iso(row.created_at),
  };
}

const SEGMENT_COLUMNS = `segment_id, content_id, seq, start_ms, end_ms, type, source_leaf,
  text, created_by, created_at, updated_by, updated_at`;

const OBJECT_COLUMNS = `object_id, content_id, bucket, object_key, size_bytes,
  content_type, source, created_by, created_at`;

async function inTx<T>(pool: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function getSegmentRow(pool: Pool, segmentId: string): Promise<SegmentRow | null> {
  const result = await pool.query<SegmentRow>(
    `SELECT ${SEGMENT_COLUMNS} FROM video_segments WHERE segment_id = $1`,
    [segmentId],
  );
  return result.rows[0] ?? null;
}

export async function getObjectRow(pool: Pool, objectId: string): Promise<ObjectRow | null> {
  const result = await pool.query<ObjectRow>(
    `SELECT ${OBJECT_COLUMNS} FROM video_objects WHERE object_id = $1`,
    [objectId],
  );
  return result.rows[0] ?? null;
}

export async function createSegment(
  pool: Pool,
  input: {
    contentId: string;
    tenantId: string;
    seq: number | null;
    start_ms: number | null;
    end_ms: number | null;
    type: string;
    source_leaf: string | null;
    text: string;
    actor: Actor;
    via: CredentialVia;
  },
) {
  if (!SEGMENT_TYPES.includes(input.type as (typeof SEGMENT_TYPES)[number])) {
    throw new AppError(
      422,
      `unknown segment type '${input.type}'; valid: ${SEGMENT_TYPES.join(', ')}`,
    );
  }
  if (!input.text.trim()) {
    throw new AppError(422, 'segment text must not be empty');
  }
  return inTx(pool, async (client) => {
    let seq = input.seq;
    if (seq === null) {
      const maxResult = await client.query<{ max: number | null }>(
        'SELECT MAX(seq) AS max FROM video_segments WHERE content_id = $1',
        [input.contentId],
      );
      seq = Number(maxResult.rows[0]?.max ?? 0) + 1;
    }
    const segmentId = randomUUID();
    const result = await client.query<SegmentRow>(
      `INSERT INTO video_segments
         (segment_id, content_id, seq, start_ms, end_ms, type, source_leaf, text, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING ${SEGMENT_COLUMNS}`,
      [
        segmentId,
        input.contentId,
        seq,
        input.start_ms,
        input.end_ms,
        input.type,
        input.source_leaf,
        input.text,
        input.actor.id,
      ],
    );
    await appendAudit(client, {
      tenantId: input.tenantId,
      actorId: input.actor.id,
      actorRoles: input.actor.roles,
      via: input.via,
      action: 'video_segment.create',
      entityType: 'video_segment',
      entityId: segmentId,
      detail: { content_id: input.contentId, seq, type: input.type },
    });
    return segmentView(result.rows[0] as SegmentRow);
  });
}

export async function updateSegment(
  pool: Pool,
  input: {
    segmentId: string;
    tenantId: string;
    seq: number | null;
    start_ms: number | null;
    end_ms: number | null;
    type: string | null;
    source_leaf: string | null;
    text: string | null;
    actor: Actor;
    via: CredentialVia;
  },
): Promise<{ segment: Record<string, unknown>; needs_regen: boolean; contentId: string }> {
  return inTx(pool, async (client) => {
    const existingResult = await client.query<SegmentRow>(
      `SELECT ${SEGMENT_COLUMNS} FROM video_segments WHERE segment_id = $1 FOR UPDATE`,
      [input.segmentId],
    );
    const existing = existingResult.rows[0];
    if (!existing) throw new AppError(404, input.segmentId);
    if (input.type !== null && !SEGMENT_TYPES.includes(input.type as (typeof SEGMENT_TYPES)[number])) {
      throw new AppError(
        422,
        `unknown segment type '${input.type}'; valid: ${SEGMENT_TYPES.join(', ')}`,
      );
    }
    const changed: Record<string, unknown> = {};
    const next = {
      seq: existing.seq,
      start_ms: existing.start_ms,
      end_ms: existing.end_ms,
      type: existing.type,
      source_leaf: existing.source_leaf,
      text: existing.text,
    };
    if (input.seq !== null && input.seq !== existing.seq) {
      changed.seq = { from: existing.seq, to: input.seq };
      next.seq = input.seq;
    }
    if (input.start_ms !== null && input.start_ms !== existing.start_ms) {
      changed.start_ms = { from: existing.start_ms, to: input.start_ms };
      next.start_ms = input.start_ms;
    }
    if (input.end_ms !== null && input.end_ms !== existing.end_ms) {
      changed.end_ms = { from: existing.end_ms, to: input.end_ms };
      next.end_ms = input.end_ms;
    }
    if (input.type !== null && input.type !== existing.type) {
      changed.type = { from: existing.type, to: input.type };
      next.type = input.type;
    }
    if (input.source_leaf !== null && input.source_leaf !== existing.source_leaf) {
      changed.source_leaf = { from: existing.source_leaf, to: input.source_leaf };
      next.source_leaf = input.source_leaf;
    }
    let needsRegen = false;
    if (input.text !== null && input.text.trim() && input.text !== existing.text) {
      changed.text = { from_len: existing.text.length, to_len: input.text.length };
      next.text = input.text;
      needsRegen = true;
    }
    const result = await client.query<SegmentRow>(
      `UPDATE video_segments
          SET seq = $2, start_ms = $3, end_ms = $4, type = $5, source_leaf = $6,
              text = $7, updated_by = $8, updated_at = now()
        WHERE segment_id = $1
        RETURNING ${SEGMENT_COLUMNS}`,
      [
        input.segmentId,
        next.seq,
        next.start_ms,
        next.end_ms,
        next.type,
        next.source_leaf,
        next.text,
        input.actor.id,
      ],
    );
    await appendAudit(client, {
      tenantId: input.tenantId,
      actorId: input.actor.id,
      actorRoles: input.actor.roles,
      via: input.via,
      action: 'video_segment.update',
      entityType: 'video_segment',
      entityId: input.segmentId,
      detail: {
        content_id: existing.content_id,
        changed,
        needs_regen: needsRegen,
      },
    });
    return {
      segment: segmentView(result.rows[0] as SegmentRow),
      needs_regen: needsRegen,
      contentId: existing.content_id,
    };
  });
}

export async function registerObject(
  pool: Pool,
  input: {
    contentId: string;
    tenantId: string;
    bucket: string;
    objectKey: string;
    sizeBytes: number | null;
    contentType: string | null;
    source: string;
    actor: Actor;
    via: CredentialVia;
  },
) {
  if (!OBJECT_SOURCES.includes(input.source as (typeof OBJECT_SOURCES)[number])) {
    throw new AppError(
      422,
      `unknown object source '${input.source}'; valid: ${OBJECT_SOURCES.join(', ')}`,
    );
  }
  return inTx(pool, async (client) => {
    const objectId = randomUUID();
    const result = await client.query<ObjectRow>(
      `INSERT INTO video_objects
         (object_id, content_id, bucket, object_key, size_bytes, content_type, source, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${OBJECT_COLUMNS}`,
      [
        objectId,
        input.contentId,
        input.bucket,
        input.objectKey,
        input.sizeBytes,
        input.contentType,
        input.source,
        input.actor.id,
      ],
    );
    await appendAudit(client, {
      tenantId: input.tenantId,
      actorId: input.actor.id,
      actorRoles: input.actor.roles,
      via: input.via,
      action: 'video_object.register',
      entityType: 'video_object',
      entityId: objectId,
      detail: {
        content_id: input.contentId,
        bucket: input.bucket,
        object_key: input.objectKey,
        size_bytes: input.sizeBytes,
        source: input.source,
      },
    });
    return objectView(result.rows[0] as ObjectRow);
  });
}

export function safeObjectFilename(filename: string): string {
  if (!filename || filename === '.' || filename === '..') {
    throw new AppError(422, 'invalid filename');
  }
  if (filename.includes('/') || filename.includes('\\')) {
    throw new AppError(422, 'invalid filename');
  }
  for (let index = 0; index < filename.length; index += 1) {
    const code = filename.charCodeAt(index);
    if (code < 32 || code === 127) throw new AppError(422, 'invalid filename');
  }
  return filename;
}
