# loom-backend-ts (L0 spike + L1 foundation)

Node 22 + TypeScript strict workspace for the Loom backend migration.

## Commands

```bash
npm ci
npm run typecheck
npm test
npm start  # tsx src/server.ts, PORT defaults to 8000
npm run verify:t0b2  # 隔离 PG 临时库：baseline -> PWS/fixture -> assemble(final_id) -> content generate -> revise/edit/approve + 负向
```

Tier 0 cutover: bind `PORT=3032` with PG16 + Redis; in-process `verify:t0b2` only needs PG16 (defaults to local `8701` admin DSN, override with `T0B2_ADMIN_DSN`; port override `T0B2_PORT`, default `3032`).

Environment: `LOOM_DATABASE_DSN` (default `postgresql+asyncpg://loom:loom@localhost:8701/loom`),
`LOOM_REDIS_DSN` (default `redis://localhost:8702/0`), `LOOM_STAFF_AUTH_ENABLED`,
`LOOM_HOST` (default `127.0.0.1`), `PORT`, optional `LOOM_S3_ENDPOINT_URL` /
`LOOM_S3_BUCKET` / `LOOM_AWS_ACCESS_KEY_ID` / `LOOM_AWS_SECRET_ACCESS_KEY`,
`LOOM_CONFIG_CACHE_BROADCAST_ENABLED` (default off) / `LOOM_CONFIG_CACHE_TTL_SECONDS` (default 300).

Gate: `./scripts/verify.sh` (typecheck + tests + OpenAPI route parity + baseline asset sanity).
OpenAPI parity: `npm run check:openapi` compares Fastify registered routes with
`fixtures/openapi-routes.json` (232 paths / 275 operations) and fails if a TS route
is not present in the Python baseline.
Container (no-traffic candidate, build from repo root):
`docker build -f backend-ts/Dockerfile -t loom-backend-ts:local .`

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
  (`schema.sql` 79 tables + INSERT `seed.sql`), `ts_schema_migrations` runner;
  fresh-DB apply, existing-DB mark-only, and idempotency covered by tests.
- Platform config routes: fit-weights GET/PUT, slot-type-defaults GET/PUT,
  pcp-templates GET, pool-options GET/PUT/archive (operations / dictionary_admin
  hard staff-token gates, shape validation, audit).
- Tenant routes: admin list/provision/detail/change-plan/pause/resume/token-usage,
  customer `GET /api/tenants/:tenant_id` (onboarding counts, monthly token ledger).
- Content-goals dictionary routes: GET `/api/admin/content-goals` (query actor gate,
  `include_archived`), PUT upsert, POST `/:code/archive` (dictionary_admin only,
  ratio bounds, audit).
- Config center routes: GET list/item, GET `/:key/history`, PUT `/:key`,
  POST `/:key/rollback` (new version + `config.rollback` audit + cache/invalidation).
- `src/core/config_cache.ts` + `config_broadcast.ts`: process-local config snapshot
  cache with version-gated incremental reload and Redis pub/sub invalidation
  subscriber (key or `*`) plus TTL safety-net reload; PUT config updates the local
  cache after commit and publishes best-effort.
- `src/core/object_storage.ts`: S3 wrapper matching Python `_s3_client()`
  (503 when `LOOM_S3_ENDPOINT_URL` is empty, 502 on upstream failure, streamed
  GET body); `src/core/pgvector.ts`: parameter-safe vector literal helpers.

Tests use real local PG16/Redis and temporary databases cleaned after each run.
