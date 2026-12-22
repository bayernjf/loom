import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { readActiveSheetRows } from '../src/core/effects/excel_io.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(here, '../fixtures');

describe('T3 ExcelJS vs openpyxl normalization fixture', () => {
  it('reads the active worksheet and produces the Python-normalized cell matrix', async () => {
    const expected = JSON.parse(
      readFileSync(resolve(fixtureDir, 'effects-backfill-python.json'), 'utf8'),
    ) as {
      sheet_name: string;
      header: string[];
      normalized_rows: string[][];
    };
    const workbook = readFileSync(resolve(fixtureDir, 'effects-backfill.xlsx'));

    const result = await readActiveSheetRows(workbook, expected.header.length);
    expect(result.sheetName).toBe(expected.sheet_name);
    expect(result.rows).toEqual(expected.normalized_rows);
  });
});
