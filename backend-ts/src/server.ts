import { Redis } from 'ioredis';
import { Pool } from 'pg';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = new Pool({ connectionString: config.databaseDsn });
  const redis = new Redis(config.redisDsn, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
  });

  try {
    await pool.query('SELECT 1');
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== 'PONG') throw new Error(`unexpected redis ping response: ${pong}`);
  } catch (error) {
    await pool.end().catch(() => undefined);
    redis.disconnect();
    throw error;
  }

  const app = buildApp({
    pool,
    redis,
    staffAuthEnabled: config.staffAuthEnabled,
  });

  const shutdown = async () => {
    await app.close();
    await pool.end();
    redis.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await app.listen({ port: config.port, host: config.host });
  process.stdout.write(`loom-backend-ts listening on http://${config.host}:${config.port}\n`);
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});