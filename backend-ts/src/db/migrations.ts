import type { Pool, PoolClient } from 'pg';

export const BASELINE_VERSION = '0072_kup_candidate_skeleton';

export interface BaselineOptions {
  schemaSql: string;
  seedSql: string;
  baselineVersion?: string;
}

export type BaselineOutcome = 'applied' | 'marked-existing' | 'already';

/**
 * Remove psql meta-commands emitted by recent pg_dump versions (`\restrict`,
 * `\unrestrict`) so the dump can run through node-postgres.
 */
export function sanitizeDump(sql: string): string {
  return sql
    .split('\n')
    .filter((line) => !line.startsWith('\\restrict') && !line.startsWith('\\unrestrict'))
    .join('\n');
}

async function hasExistingSchema(client: PoolClient): Promise<boolean> {
  const result = await client.query<{ present: boolean }>(
    `SELECT (to_regclass('public.config_items') IS NOT NULL) AS present`,
  );
  return result.rows[0]?.present === true;
}

/**
 * L1 migration baseline runner.
 *
 * - Existing Loom DB (config_items present): record baseline 0072 only.
 * - Fresh DB: execute schema.sql + seed.sql, then record baseline.
 * - Repeated call is idempotent (`already`).
 */
export async function ensureBaseline(
  pool: Pool,
  options: BaselineOptions,
): Promise<BaselineOutcome> {
  const version = options.baselineVersion ?? BASELINE_VERSION;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `CREATE TABLE IF NOT EXISTS public.ts_schema_migrations (
         version text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now(),
         note text
       )`,
    );
    const existingBaseline = await client.query(
      'SELECT 1 FROM public.ts_schema_migrations WHERE version = $1',
      [version],
    );
    if (existingBaseline.rowCount && existingBaseline.rowCount > 0) {
      await client.query('COMMIT');
      return 'already';
    }

    const existing = await hasExistingSchema(client);
    if (existing) {
      await client.query(
        'INSERT INTO public.ts_schema_migrations (version, note) VALUES ($1, $2)',
        [version, 'marked existing schema as baseline'],
      );
      await client.query('COMMIT');
      return 'marked-existing';
    }

    await client.query(sanitizeDump(options.schemaSql));
    await client.query(sanitizeDump(options.seedSql));
    // pg_dump sets search_path to '' for the session; restore it for pooled reuse.
    await client.query('RESET search_path');
    await client.query(
      'INSERT INTO public.ts_schema_migrations (version, note) VALUES ($1, $2)',
      [version, 'applied schema.sql + seed.sql baseline'],
    );
    await client.query('COMMIT');
    return 'applied';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
