import { Kysely, PostgresDialect } from 'kysely';
import type { Pool } from 'pg';

export interface ConfigItemTable {
  key: string;
  category: string;
  value: unknown;
  value_type: string;
  validation: Record<string, unknown> | null;
  source_ref: string;
  version: number;
  updated_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface Database {
  config_items: ConfigItemTable;
}

export function createDb(pool: Pool): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
  });
}