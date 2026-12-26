export interface ModelHubSsoConfig {
  enabled: boolean;
  hubUrl: string;
  hubPublicUrl: string;
  projectToken: string;
  clientId: string;
  publicUrl: string;
  sessionSecret: string;
  roles: string[];
}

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
  videoUploadMaxBytes: number;
  mcpEnabled: boolean;
  distributedLockEnabled: boolean;
  discardPurgeEnabled: boolean;
  discardPurgeBatch: number;
  pcpWeeklyScanEnabled: boolean;
  pcpAiRecalcEnabled: boolean;
  videoRealEnabled: boolean;
  backfillUploadMaxRows: number;
  importWorkerEnabled: boolean;
  modelHub: ModelHubSsoConfig;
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
    videoUploadMaxBytes: Number(env.LOOM_VIDEO_UPLOAD_MAX_BYTES ?? 500 * 1024 * 1024),
    mcpEnabled: ['1', 'true', 'yes', 'on'].includes(
      (env.LOOM_MCP_ENABLED ?? '').trim().toLowerCase(),
    ),
    distributedLockEnabled: ['1', 'true', 'yes', 'on'].includes(
      (env.LOOM_DISTRIBUTED_LOCK_ENABLED ?? '').trim().toLowerCase(),
    ),
    discardPurgeEnabled: ['1', 'true', 'yes', 'on'].includes(
      (env.LOOM_DISCARD_PURGE_ENABLED ?? '').trim().toLowerCase(),
    ),
    discardPurgeBatch: Number(env.LOOM_DISCARD_PURGE_BATCH ?? 200),
    pcpWeeklyScanEnabled: ['1', 'true', 'yes', 'on'].includes(
      (env.LOOM_PCP_WEEKLY_SCAN_ENABLED ?? '').trim().toLowerCase(),
    ),
    pcpAiRecalcEnabled: ['1', 'true', 'yes', 'on'].includes(
      (env.LOOM_PCP_AI_RECALC_ENABLED ?? '').trim().toLowerCase(),
    ),
    videoRealEnabled: ['1', 'true', 'yes', 'on'].includes(
      (env.LOOM_VIDEO_REAL_ENABLED ?? '').trim().toLowerCase(),
    ),
    backfillUploadMaxRows: Number(env.LOOM_BACKFILL_UPLOAD_MAX_ROWS ?? 10000),
    importWorkerEnabled: ['1', 'true', 'yes', 'on'].includes(
      (env.LOOM_IMPORT_WORKER_ENABLED ?? '').trim().toLowerCase(),
    ),
    modelHub: {
      enabled: ['1', 'true', 'yes', 'on'].includes(
        (env.LOOM_MODEL_HUB_SSO_ENABLED ?? '').trim().toLowerCase(),
      ),
      hubUrl: (env.LOOM_MODEL_HUB_URL ?? 'http://127.0.0.1:8791').trim().replace(/\/+$/, ''),
      hubPublicUrl: (env.LOOM_MODEL_HUB_SSO_HUB_PUBLIC_URL ?? '').trim().replace(/\/+$/, ''),
      projectToken: (env.LOOM_MODEL_HUB_PROJECT_TOKEN ?? '').trim(),
      clientId: (env.LOOM_MODEL_HUB_SSO_CLIENT_ID ?? 'loom').trim() || 'loom',
      publicUrl: (env.LOOM_MODEL_HUB_PUBLIC_URL ?? 'http://127.0.0.1:8000').trim().replace(/\/+$/, ''),
      sessionSecret: (env.LOOM_MODEL_HUB_SESSION_SECRET ?? '').trim(),
      roles: (env.LOOM_MODEL_HUB_SSO_ROLES ?? 'platform_admin')
        .split(',')
        .map((role) => role.trim())
        .filter(Boolean),
    },
  };
}