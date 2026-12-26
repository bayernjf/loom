import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { loadConfig } from '../src/config.js';
import { ensureBaseline } from '../src/db/migrations.js';

const here = dirname(fileURLToPath(import.meta.url));
const pool = new Pool({ connectionString: loadConfig().databaseDsn });
try {
  const schemaSql = await readFile(resolve(here, '../migrations/baseline/schema.sql'), 'utf8');
  const seedSql = await readFile(resolve(here, '../migrations/baseline/seed.sql'), 'utf8');
  const outcome = await ensureBaseline(pool, { schemaSql, seedSql });
  console.log(`loom backend-ts baseline: ${outcome}`);
} finally {
  await pool.end();
}
