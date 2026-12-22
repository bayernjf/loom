import { readFileSync } from 'node:fs';

export interface RouteRef {
  method: string;
  path: string;
}

export interface OpenApiBaseline {
  path_count: number;
  operation_count: number;
  routes: RouteRef[];
}

export interface ParityReport {
  baselineOperations: number;
  implementedOperations: number;
  unknownTsRoutes: RouteRef[];
  missingRoutes: RouteRef[];
  coveragePercent: number;
}

export function normalizeOpenApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

export function routeKey(route: RouteRef): string {
  return `${route.method.toUpperCase()} ${route.path}`;
}

export function loadBaseline(filePath: string): OpenApiBaseline {
  return JSON.parse(readFileSync(filePath, 'utf8')) as OpenApiBaseline;
}

export function compareRoutes(tsRoutes: readonly RouteRef[], baseline: OpenApiBaseline): ParityReport {
  const baselineSet = new Set(baseline.routes.map((route) => routeKey(route)));
  const normalizedTs = tsRoutes
    .map((route) => ({ method: route.method.toUpperCase(), path: normalizeOpenApiPath(route.path) }))
    .filter((route, index, all) => all.findIndex((other) => routeKey(other) === routeKey(route)) === index)
    .sort((a, b) => routeKey(a).localeCompare(routeKey(b)));

  const unknownTsRoutes = normalizedTs.filter((route) => !baselineSet.has(routeKey(route)));
  const tsSet = new Set(normalizedTs.map((route) => routeKey(route)));
  const missingRoutes = baseline.routes
    .filter((route) => !tsSet.has(routeKey(route)))
    .sort((a, b) => routeKey(a).localeCompare(routeKey(b)));

  const implementedOperations = normalizedTs.length - unknownTsRoutes.length;
  return {
    baselineOperations: baseline.routes.length,
    implementedOperations,
    unknownTsRoutes,
    missingRoutes,
    coveragePercent: baseline.routes.length
      ? Math.round((implementedOperations / baseline.routes.length) * 10_000) / 100
      : 0,
  };
}
