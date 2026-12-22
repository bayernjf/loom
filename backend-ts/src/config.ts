export interface AppConfig {
  databaseDsn: string;
  redisDsn: string;
  staffAuthEnabled: boolean;
  port: number;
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
  };
}