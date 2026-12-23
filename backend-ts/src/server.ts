import { Redis } from 'ioredis';
import { Pool } from 'pg';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { ConfigInvalidationSubscriber } from './core/config_broadcast.js';
import { ConfigCache, type ConfigCacheSource } from './core/config_cache.js';
import type { LockRedisLike } from './core/leader_lock.js';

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

  const configCache = new ConfigCache();
  try {
    await configCache.reload(pool as unknown as ConfigCacheSource);
  } catch (error) {
    console.warn('config cache initial reload failed; serving with empty cache', error);
  }

  let subscriber: ConfigInvalidationSubscriber | null = null;
  let subscriberRedis: ReturnType<typeof redis.duplicate> | null = null;
  if (config.configCacheBroadcastEnabled) {
    try {
      subscriberRedis = redis.duplicate();
      subscriber = new ConfigInvalidationSubscriber(subscriberRedis, configCache, pool as unknown as ConfigCacheSource, {
        ttlMs: config.configCacheTtlMs,
        onError: (error) => console.warn('config invalidation subscriber error', error),
      });
      await subscriber.start();
    } catch (error) {
      console.warn('config broadcast subscriber failed to start; continuing without it', error);
      subscriber = null;
      subscriberRedis?.disconnect();
      subscriberRedis = null;
    }
  }

  const app = buildApp({
    pool,
    redis,
    staffAuthEnabled: config.staffAuthEnabled,
    configCache,
    configPublisher: config.configCacheBroadcastEnabled && subscriber ? redis : null,
    lockRedis: redis as unknown as LockRedisLike,
    modelHub: config.modelHub,
  });

  const shutdown = async () => {
    await subscriber?.stop().catch(() => undefined);
    subscriberRedis?.disconnect();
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