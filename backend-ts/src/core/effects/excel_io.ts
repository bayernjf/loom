import ExcelJS from 'exceljs';

/**
 * L0 T3 spike: ExcelJS read/normalization parity with
 * `backend/app/core/effects/excel_io.py`.
 *
 * V1 only reads the active worksheet, uses cached formula results, and
 * normalizes every cell to a string before validation.
 */
export function normalizeCellValue(value: ExcelJS.CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : String(value);
  }
  if (value instanceof Date) {
    // openpyxl returns a naive datetime for Excel date cells; preserve its
    // wall-clock value without inventing a client timezone.
    return value.toISOString().slice(0, 19);
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    if ('result' in value) {
      return normalizeCellValue(value.result as ExcelJS.CellValue);
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    return String(value);
  }
  return String(value);
}

export function normalizeRow(cells: string[], tableWidth: number): string[] {
  let width = cells.length;
  while (width > 0 && (cells[width - 1] ?? '').trim() === '') width -= 1;
  const trimmed = cells.slice(0, width);
  if (width <= tableWidth) {
    return [...trimmed, ...Array.from({ length: tableWidth - trimmed.length }, () => '')];
  }
  return trimmed;
}

export async function readActiveSheetRows(
  buffer: Buffer,
  tableWidth: number,
): Promise<{ sheetName: string; rows: string[][] }> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as never);
  const views = workbook.views as Array<{ activeTab?: number }> | undefined;
  const activeIndex = views?.[0]?.activeTab ?? 0;
  const worksheet = workbook.worksheets[activeIndex] ?? workbook.worksheets[0];
  if (!worksheet) throw new Error('workbook has no active worksheet');

  const rows: string[][] = [];
  for (let rowNumber = 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const lastColumn = Math.max(row.cellCount, tableWidth);
    const cells: string[] = [];
    for (let col = 1; col <= lastColumn; col += 1) {
      const value = row.getCell(col).value;
      cells.push(normalizeCellValue(value as ExcelJS.CellValue | undefined));
    }
    rows.push(normalizeRow(cells, tableWidth));
  }
  return { sheetName: worksheet.name, rows };
}
