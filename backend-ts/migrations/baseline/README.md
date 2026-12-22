# Loom TypeScript baseline (Alembic head `0072_kup_candidate_skeleton`)

Generated 2026-12-22 from a fresh PG16 database after `alembic upgrade head`
(in a temporary database, then dropped). `alembic_version` is intentionally
excluded; `ts_schema_migrations` records the baseline instead.

- `schema.sql`: schema-only dump, canonicalized once through a restore/dump
  cycle so repeated `schema.sql` restores re-dump without expression-format
  drift. Contains `pgvector` extension, 79 tables.
- `seed.sql`: data-only dump using `INSERT` statements (not `COPY`) so
  node-postgres can execute it directly; run after `schema.sql`.

`backend-ts/src/db/migrations.ts` loads both files and records the baseline in
`public.ts_schema_migrations`; `tests/migrations.test.ts` verifies fresh-PG16
apply + idempotency. Re-generate these files from Alembic whenever the legacy
head changes before the TS cutover.
