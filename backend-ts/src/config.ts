export interface AppConfig {
  databaseDsn: string;
  redisDsn: string;
  staffAuthEnabled: boolean;
  port: number;
  host: string;
  s3EndpointUrl: string | null;
  s3Bucket: string;
  awsAccessKeyId: string | null;
  awsSecretAccessKey: string | null;
  configCacheBroadcastEnabled: boolean;
  configCacheTtlMs: number;
  publicBaseUrl: string;
}

export function normalizeDatabaseDsn(dsn: string): string {
  return dsn
    .replace(/^postgresql\+asyncpg:/, 'postgresql:')
    .replace(/^postgres\+asyncpg:/, 'postgres:');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const rawStaffGate = (env.LOOM_STAFF_AUTH_ENABLED ?? '').trim().toLowerCase();
  return {
    databaseDsn: normalizeDatabaseDsn(
      env.LOOM_DATABASE_DSN ?? 'postgresql+asyncpg://loom:loom@localhost:8701/loom',
    ),
    redisDsn: env.LOOM_REDIS_DSN ?? 'redis://localhost:8702/0',
    staffAuthEnabled: ['1', 'true', 'yes', 'on'].includes(rawStaffGate),
    port: Number(env.PORT ?? 8000),
    host: (env.LOOM_HOST ?? '127.0.0.1').trim() || '127.0.0.1',
    s3EndpointUrl: (env.LOOM_S3_ENDPOINT_URL ?? '').trim() || null,
    s3Bucket: (env.LOOM_S3_BUCKET ?? 'loom').trim() || 'loom',
    awsAccessKeyId: (env.LOOM_AWS_ACCESS_KEY_ID ?? '').trim() || null,
    awsSecretAccessKey: (env.LOOM_AWS_SECRET_ACCESS_KEY ?? '').trim() || null,
    configCacheBroadcastEnabled: ['1', 'true', 'yes', 'on'].includes(
      (env.LOOM_CONFIG_CACHE_BROADCAST_ENABLED ?? '').trim().toLowerCase(),
    ),
    configCacheTtlMs: Number(env.LOOM_CONFIG_CACHE_TTL_SECONDS ?? 300) * 1000,
    publicBaseUrl: (env.LOOM_PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, ''),
  };
}