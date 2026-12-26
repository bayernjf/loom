/**
 * In-process config snapshot cache (mirrors Python app/core/config_center/cache.py).
 * Version vectors guard incremental reloads against out-of-order stale snapshots.
 */
export interface ConfigCacheRow {
  key: string;
  value: unknown;
  version: number;
}

export interface ConfigCacheSource {
  query(sql: string, params?: unknown[]): Promise<{ rows: ConfigCacheRow[] }>;
}

export interface ReloadKeysResult {
  accepted: number;
  skipped: number;
  removed: number;
}

export class ConfigCache {
  private snapshot: Record<string, unknown> = {};
  private versions: Record<string, number> = {};
  loadedAt: number | null = null;
  loaded = false;

  async reload(source: ConfigCacheSource): Promise<void> {
    const result = await source.query('SELECT key, value, version FROM config_items');
    const snapshot: Record<string, unknown> = {};
    const versions: Record<string, number> = {};
    for (const row of result.rows) {
      snapshot[row.key] = row.value;
      versions[row.key] = Number(row.version);
    }
    this.snapshot = snapshot;
    this.versions = versions;
    this.loaded = true;
    this.loadedAt = Date.now();
  }

  async reloadKeys(source: ConfigCacheSource, keys: readonly string[]): Promise<ReloadKeysResult> {
    const result: ReloadKeysResult = { accepted: 0, skipped: 0, removed: 0 };
    const keyList = [...new Set(keys)];
    if (keyList.length === 0) return result;
    const queryResult = await source.query(
      'SELECT key, value, version FROM config_items WHERE key = ANY($1::text[])',
      [keyList],
    );
    const fresh = new Map(queryResult.rows.map((row) => [row.key, row]));
    const snapshot = { ...this.snapshot };
    const versions = { ...this.versions };
    for (const key of keyList) {
      const row = fresh.get(key);
      if (!row) {
        delete snapshot[key];
        if (key in versions) {
          delete versions[key];
          result.removed += 1;
        }
        continue;
      }
      const current = versions[key];
      if (current !== undefined && Number(row.version) < current) {
        result.skipped += 1;
        continue;
      }
      snapshot[key] = row.value;
      versions[key] = Number(row.version);
      result.accepted += 1;
    }
    this.snapshot = snapshot;
    this.versions = versions;
    this.loaded = true;
    this.loadedAt = Date.now();
    return result;
  }

  apply(updates: Record<string, unknown>, versions?: Record<string, number>): void {
    this.snapshot = { ...this.snapshot, ...updates };
    if (versions) this.versions = { ...this.versions, ...versions };
    this.loaded = true;
    this.loadedAt = Date.now();
  }

  invalidate(): void {
    this.snapshot = {};
    this.versions = {};
    this.loaded = false;
    this.loadedAt = null;
  }

  versionOf(key: string): number | undefined {
    return this.versions[key];
  }

  get<T = unknown>(key: string, fallback?: T): T | undefined {
    return (key in this.snapshot ? this.snapshot[key] : fallback) as T | undefined;
  }

  getInt(key: string, fallback: number): number {
    const value = this.snapshot[key];
    return value === undefined || value === null ? fallback : Number(value);
  }

  getFloat(key: string, fallback: number): number {
    const value = this.snapshot[key];
    return value === undefined || value === null ? fallback : Number(value);
  }

  getBool(key: string, fallback: boolean): boolean {
    const value = this.snapshot[key];
    return value === undefined || value === null ? fallback : Boolean(value);
  }

  getStr(key: string, fallback: string): string {
    const value = this.snapshot[key];
    return value === undefined || value === null ? fallback : String(value);
  }
}
