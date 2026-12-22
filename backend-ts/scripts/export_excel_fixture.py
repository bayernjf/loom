#!/usr/bin/env python3
"""Generate an .xlsx effects-backfill fixture and Python openpyxl oracle output."""

from __future__ import annotations

import datetime as dt
import io
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from openpyxl import Workbook  # noqa: E402
from app.core.effects.csv_io import HEADER_COLUMNS  # noqa: E402
from app.core.effects.excel_io import normalize_cell  # noqa: E402


def main() -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = "backfill"
    ws.append(list(HEADER_COLUMNS))
    ws.append(
        [
            "post-1",
            "2026-09-20T12:00:00+08:00",
            100,
            20,
            100.0,
            True,
            None,
            1.0,
            0.12,
        ]
    )
    ws.append(
        [
            "post-2",
            dt.datetime(2026, 9, 20, 12, 0, 0),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
        ]
    )
    buf = io.BytesIO()
    wb.save(buf)
    root = Path(__file__).resolve().parents[1]
    xlsx_path = root / "fixtures" / "effects-backfill.xlsx"
    xlsx_path.write_bytes(buf.getvalue())

    normalized_rows = []
    for row in ws.iter_rows(values_only=True):
        cells = [normalize_cell(value) for value in row]
        width = len(cells)
        while width > 0 and cells[width - 1].strip() == "":
            width -= 1
        trimmed = cells[:width]
        if width <= len(HEADER_COLUMNS):
            trimmed = trimmed + [""] * (len(HEADER_COLUMNS) - len(trimmed))
        normalized_rows.append(trimmed)

    payload = {
        "source": "openpyxl + app.core.effects.excel_io.normalize_cell",
        "sheet_name": ws.title,
        "header": list(HEADER_COLUMNS),
        "normalized_rows": normalized_rows,
    }
    json_path = root / "fixtures" / "effects-backfill-python.json"
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {xlsx_path} ({len(buf.getvalue())} bytes) and {json_path}")


if __name__ == "__main__":
    main()
