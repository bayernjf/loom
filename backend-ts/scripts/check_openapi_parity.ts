import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';

import { buildApp } from '../src/app.js';
import { compareRoutes, loadBaseline } from '../src/openapi_parity.js';

const here = dirname(fileURLToPath(import.meta.url));
const baselinePath = resolve(here, '../fixtures/openapi-routes.json');
const baseline = loadBaseline(baselinePath);
const app = buildApp({
  pool: {} as Pool,
  staffAuthEnabled: false,
});
const report = compareRoutes(app.registeredRoutes, baseline);

console.log(
  `TS OpenAPI parity: ${report.implementedOperations}/${report.baselineOperations} operations ` +
    `(${report.coveragePercent}%), unknown=${report.unknownTsRoutes.length}, missing=${report.missingRoutes.length}`,
);
for (const route of app.registeredRoutes) console.log(`  implemented: ${route.method} ${route.path}`);
if (report.unknownTsRoutes.length > 0) {
  for (const route of report.unknownTsRoutes) {
    console.error(`  UNKNOWN TS route not in Python OpenAPI baseline: ${route.method} ${route.path}`);
  }
  process.exitCode = 1;
}
