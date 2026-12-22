import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface C1IndustryView {
  industry: string;
  keywords: string[];
  threshold: number;
  sensitive: boolean;
  enabled: boolean;
  is_default: boolean;
}

export interface C1IndustryCreateInput {
  industry: string;
  keywords: string[];
  threshold: number;
  sensitive: boolean;
  enabled: boolean;
  is_default: boolean;
}

export interface C1IndustryPatchInput {
  keywords?: string[] | null | undefined;
  threshold?: number | null | undefined;
  sensitive?: boolean | null | undefined;
  enabled?: boolean | null | undefined;
}

interface C1IndustryRow {
  industry: string;
  keywords: unknown;
  threshold: number;
  sensitive: boolean;
  enabled: boolean;
  is_default: boolean;
}

const COLUMNS = `industry, keywords, threshold, sensitive, enabled, is_default`;

function toView(row: C1IndustryRow): C1IndustryView {
  return {
    industry: row.industry,
    keywords: Array.isArray(row.keywords) ? row.keywords.map((word) => String(word)) : [],
    threshold: Number(row.threshold),
    sensitive: Boolean(row.sensitive),
    enabled: Boolean(row.enabled),
    is_default: Boolean(row.is_default),
  };
}

function assertOperations(actor: Actor): void {
  if (!actor.roles.includes('operations')) {
    throw new AppError(403, 'requires one of roles: operations');
  }
}

export async function listC1Industries(pool: Pool): Promise<C1IndustryView[]> {
  const result = await pool.query<C1IndustryRow>(
    `SELECT ${COLUMNS} FROM c1_industry_thresholds ORDER BY industry`,
  );
  return result.rows.map(toView);
}

export async function createC1Industry(
  pool: Pool,
  item: C1IndustryCreateInput,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ industry: string }> {
  assertOperations(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query<{ industry: string }>(
      `INSERT INTO c1_industry_thresholds
         (industry, keywords, threshold, sensitive, enabled, is_default, updated_at)
       VALUES ($1, $2::jsonb, $3, $4, $5, $6, now())
       RETURNING industry`,
      [
        item.industry,
        JSON.stringify(item.keywords),
        item.threshold,
        item.sensitive,
        item.enabled,
        item.is_default,
      ],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'c1.industry_create',
      entityType: 'c1_industry_thresholds',
      entityId: item.industry,
      detail: { threshold: item.threshold, sensitive: item.sensitive },
      via,
    });
    await client.query('COMMIT');
    return { industry: inserted.rows[0]!.industry };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if ((error as { code?: string }).code === '23505') {
      throw new AppError(409, 'industry already exists');
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function patchC1Industry(
  pool: Pool,
  industry: string,
  patch: C1IndustryPatchInput,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<{ industry: string; threshold: number }> {
  assertOperations(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ industry: string }>(
      `SELECT industry FROM c1_industry_thresholds WHERE industry = $1`,
      [industry],
    );
    if (existing.rows.length === 0) throw new AppError(404, industry);

    const sets: string[] = [];
    const params: unknown[] = [industry];
    const detail: Record<string, unknown> = {};
    if (patch.keywords !== undefined && patch.keywords !== null) {
      params.push(JSON.stringify(patch.keywords));
      sets.push(`keywords = $${params.length}::jsonb`);
      detail.keywords = patch.keywords;
    }
    if (patch.threshold !== undefined && patch.threshold !== null) {
      params.push(patch.threshold);
      sets.push(`threshold = $${params.length}`);
      detail.threshold = patch.threshold;
    }
    if (patch.sensitive !== undefined && patch.sensitive !== null) {
      params.push(patch.sensitive);
      sets.push(`sensitive = $${params.length}`);
      detail.sensitive = patch.sensitive;
    }
    if (patch.enabled !== undefined && patch.enabled !== null) {
      params.push(patch.enabled);
      sets.push(`enabled = $${params.length}`);
      detail.enabled = patch.enabled;
    }
    let row: { industry: string; threshold: number };
    if (sets.length > 0) {
      const updated = await client.query<{ industry: string; threshold: number }>(
        `UPDATE c1_industry_thresholds
            SET ${sets.join(', ')}, updated_at = now()
          WHERE industry = $1
         RETURNING industry, threshold`,
        params,
      );
      row = updated.rows[0]!;
    } else {
      const current = await client.query<{ industry: string; threshold: number }>(
        `SELECT industry, threshold FROM c1_industry_thresholds WHERE industry = $1`,
        [industry],
      );
      row = current.rows[0]!;
    }
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'c1.industry_update',
      entityType: 'c1_industry_thresholds',
      entityId: industry,
      detail,
      via,
    });
    await client.query('COMMIT');
    return { industry: row.industry, threshold: Number(row.threshold) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteC1Industry(
  pool: Pool,
  industry: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<void> {
  assertOperations(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ is_default: boolean }>(
      `SELECT is_default FROM c1_industry_thresholds WHERE industry = $1`,
      [industry],
    );
    if (existing.rows.length === 0) throw new AppError(404, industry);
    if (existing.rows[0]!.is_default) {
      throw new AppError(409, `${industry} is the non-deletable default tier (Q7)`);
    }
    await client.query(`DELETE FROM c1_industry_thresholds WHERE industry = $1`, [industry]);
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'c1.industry_delete',
      entityType: 'c1_industry_thresholds',
      entityId: industry,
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