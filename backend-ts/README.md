# loom-backend-ts (L0 spike + L1 foundation)

Node 22 + TypeScript strict workspace for the Loom backend migration.

## Commands

```bash
npm ci
npm run typecheck
npm test
npm start  # tsx src/server.ts, PORT defaults to 8000
```

Environment: `LOOM_DATABASE_DSN` (default `postgresql+asyncpg://loom:loom@localhost:8701/loom`),
`LOOM_REDIS_DSN` (default `redis://localhost:8702/0`), `LOOM_STAFF_AUTH_ENABLED`,
`PORT`.

## Implemented

- `src/core/model_registry/crypto.ts`: Python-compatible Fernet (`node:crypto`),
  key derivation + TTL + fingerprint; 10 cross-language fixture tests.
- `src/app.ts`: Fastify 5 + Zod scaffold: `/healthz`, Prometheus-text `/metrics`,
  staff PAT `/api/auth/me`, config-center read (Kysely) + write (version + audit),
  RFC 9457 fallback for unhandled 500s.
- `src/core/api_keys.ts` / `src/core/client_auth.ts` / `src/core/rbac.ts` /
  `src/core/audit.ts`: Agent Key (loom_) and client token (loom_client_) issue,
  list, revoke, SHA-256 verification, tenant scoping, audit identity.
- Admin routes wired: `/api/admin/agent-keys` (GET/POST/revoke, platform_admin)
  and `/api/admin/client-keys` (GET/POST/revoke, platform_admin|operations),
  matching Python response shapes and 401/403/404/422 behavior.
- `src/core/effects/excel_io.ts`: ExcelJS active-sheet read normalization matching
  Python openpyxl (`effects/excel_io.py`).
- `src/db/migrations.ts` + `migrations/baseline/`: Alembic 0072 baseline
  (`schema.sql` 79 tables + INSERT `seed.sql`), `ts_schema_migrations` runner.

Tests use real local PG16/Redis and temporary databases cleaned after each run.
