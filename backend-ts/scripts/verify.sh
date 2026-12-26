#!/usr/bin/env bash
# Local L1 gate: typecheck + tests + baseline asset sanity.
set -euo pipefail
cd "$(dirname "$0")/.."
npm run typecheck
npm run db:baseline
npm test
npm run check:openapi
test -s migrations/baseline/schema.sql
test -s migrations/baseline/seed.sql
grep -q "0072_kup_candidate_skeleton" src/db/migrations.ts
echo "loom backend-ts verify: OK"
