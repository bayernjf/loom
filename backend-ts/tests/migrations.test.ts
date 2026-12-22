import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig, normalizeDatabaseDsn } from '../src/config.js';
import { ensureBaseline } from '../src/db/migrations.js';

const here = dirname(fileURLToPath(import.meta.url));
const baselineDir = resolve(here, '../migrations/baseline');
const schemaSql = readFileSync(resolve(baselineDir, 'schema.sql'), 'utf8');
const seedSql = readFileSync(resolve(baselineDir, 'seed.sql'), 'utf8');

describe('L1 migration baseline runner (temporary PG16 database)', () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const dbName = `loom_l1_runner_${suffix}`;
  const baseConfig = loadConfig();
  const adminUrl = new URL(normalizeDatabaseDsn(baseConfig.databaseDsn));
  adminUrl.pathname = '/postgres';
  const testUrl = new URL(normalizeDatabaseDsn(baseConfig.databaseDsn));
  testUrl.pathname = `/${dbName}`;
  const adminPool = new Pool({ connectionString: adminUrl.toString() });
  let pool: Pool;

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE ${dbName}`);
    pool = new Pool({ connectionString: testUrl.toString() });
  });

  afterAll(async () => {
    if (pool) await pool.end();
    await adminPool.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await adminPool.end();
  });

  it('applies schema+seed on a fresh DB and is idempotent', async () => {
    expect(await ensureBaseline(pool, { schemaSql, seedSql })).toBe('applied');

    const tables = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    expect(Number(tables.rows[0]?.count)).toBe(80); // 79 baseline + ts_schema_migrations
    const config = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM config_items',
    );
    expect(Number(config.rows[0]?.count)).toBeGreaterThan(0);
    const versions = await pool.query<{ version: string }>(
      'SELECT version FROM public.ts_schema_migrations',
    );
    expect(versions.rows.map((row) => row.version)).toEqual(['0072_kup_candidate_skeleton']);

    expect(await ensureBaseline(pool, { schemaSql, seedSql })).toBe('already');
  });
});

describe('L1 migration baseline existing-DB branch', () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const dbName = `loom_l1_mark_${suffix}`;
  const baseConfig = loadConfig();
  const adminUrl = new URL(normalizeDatabaseDsn(baseConfig.databaseDsn));
  adminUrl.pathname = '/postgres';
  const testUrl = new URL(normalizeDatabaseDsn(baseConfig.databaseDsn));
  testUrl.pathname = `/${dbName}`;
  const adminPool = new Pool({ connectionString: adminUrl.toString() });
  let pool: Pool;

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE ${dbName}`);
    pool = new Pool({ connectionString: testUrl.toString() });
    await pool.query('CREATE TABLE public.config_items (key text PRIMARY KEY)');
  });

  afterAll(async () => {
    if (pool) await pool.end();
    await adminPool.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await adminPool.end();
  });

  it('marks an existing schema at 0072 without replaying schema or seed', async () => {
    expect(await ensureBaseline(pool, { schemaSql, seedSql })).toBe('marked-existing');
    const versions = await pool.query<{ version: string; note: string }>(
      'SELECT version, note FROM public.ts_schema_migrations',
    );
    expect(versions.rows).toEqual([
      { version: '0072_kup_candidate_skeleton', note: 'marked existing schema as baseline' },
    ]);
    const tables = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    expect(tables.rows[0]?.count).toBe('2'); // dummy config_items + ts_schema_migrations
    expect(await ensureBaseline(pool, { schemaSql, seedSql })).toBe('already');
  });
});
