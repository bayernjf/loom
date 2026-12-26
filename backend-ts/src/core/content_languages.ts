import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface ContentLanguageView {
  code: string;
  name: string;
  markets: string[];
  status: string;
}

export async function listContentLanguages(
  pool: Pool,
  includeArchived = false,
): Promise<ContentLanguageView[]> {
  const sql = includeArchived
    ? `SELECT code, name, markets, status FROM content_languages ORDER BY code`
    : `SELECT code, name, markets, status FROM content_languages WHERE status = 'active' ORDER BY code`;
  const result = await pool.query<ContentLanguageView>(sql);
  return result.rows.map((row) => ({
    code: row.code,
    name: row.name,
    markets: Array.isArray(row.markets) ? row.markets : [],
    status: row.status,
  }));
}

export interface ContentLanguageInput {
  code: string;
  name: string;
  markets: string[];
  actor: Actor;
}

function validateLanguage(input: ContentLanguageInput): { code: string; name: string; markets: string[] } {
  const code = (input.code ?? '').trim();
  const name = (input.name ?? '').trim();
  if (!code || !name) throw new AppError(422, 'invalid content language');
  const markets: string[] = [];
  for (const item of input.markets ?? []) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new AppError(422, 'invalid content language');
    }
    markets.push(item.trim());
  }
  return { code, name, markets };
}

export async function upsertContentLanguage(
  pool: Pool,
  input: ContentLanguageInput,
  via: 'staff_token' | 'declared',
): Promise<ContentLanguageView> {
  if (!input.actor.roles.includes('dictionary_admin')) {
    throw new AppError(403, 'dictionary admin role required');
  }
  const { code, name, markets } = validateLanguage(input);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<ContentLanguageView>(
      `INSERT INTO content_languages (code, name, markets, status, updated_by, updated_at)
       VALUES ($1, $2, $3::jsonb, 'active', $4, now())
       ON CONFLICT (code) DO UPDATE
          SET name = EXCLUDED.name,
              markets = EXCLUDED.markets,
              status = 'active',
              updated_by = EXCLUDED.updated_by,
              updated_at = now()
       RETURNING code, name, markets, status`,
      [code, name, JSON.stringify(markets), input.actor.id],
    );
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: input.actor.id,
      actorRoles: input.actor.roles,
      action: 'content_language.upsert',
      entityType: 'content_language',
      entityId: code,
      detail: { name, markets },
      via,
    });
    await client.query('COMMIT');
    const row = result.rows[0]!;
    return { ...row, markets: Array.isArray(row.markets) ? row.markets : [] };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function archiveContentLanguage(
  pool: Pool,
  code: string,
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<void> {
  if (!actor.roles.includes('dictionary_admin')) {
    throw new AppError(403, 'dictionary admin role required');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE content_languages
          SET status = 'archived', updated_by = $2, updated_at = now()
        WHERE code = $1`,
      [code, actor.id],
    );
    if (result.rowCount === 0) throw new AppError(404, 'content language not found');
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'content_language.archive',
      entityType: 'content_language',
      entityId: code,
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
