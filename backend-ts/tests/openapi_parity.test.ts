import { describe, expect, it } from 'vitest';

import { compareRoutes, normalizeOpenApiPath } from '../src/openapi_parity.js';

describe('OpenAPI route parity helpers', () => {
  it('normalizes Fastify params to OpenAPI braces', () => {
    expect(normalizeOpenApiPath('/api/items/:item_id/revoke')).toBe('/api/items/{item_id}/revoke');
  });

  it('reports coverage and unknown TS routes', () => {
    const baseline = {
      path_count: 3,
      operation_count: 3,
      routes: [
        { method: 'GET', path: '/healthz' },
        { method: 'GET', path: '/api/items/{item_id}' },
        { method: 'POST', path: '/api/items' },
      ],
    };
    const report = compareRoutes(
      [
        { method: 'get', path: '/healthz' },
        { method: 'GET', path: '/api/items/:item_id' },
        { method: 'DELETE', path: '/api/unknown' },
      ],
      baseline,
    );
    expect(report.implementedOperations).toBe(2);
    expect(report.coveragePercent).toBe(66.67);
    expect(report.unknownTsRoutes).toEqual([{ method: 'DELETE', path: '/api/unknown' }]);
    expect(report.missingRoutes).toEqual([{ method: 'POST', path: '/api/items' }]);
  });
});
