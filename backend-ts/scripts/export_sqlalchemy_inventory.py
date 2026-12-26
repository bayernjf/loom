#!/usr/bin/env python3
"""Export SQLAlchemy metadata + live PG16 inventory for L0 T5."""

from __future__ import annotations

import asyncio
import json
import sys
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app.core.config import get_settings  # noqa: E402
from app.core.db import Base  # noqa: E402
from app.main import app  # noqa: E402,F401
import asyncpg  # noqa: E402


def describe_type(column) -> str:
    return str(column.type)


async def live_counts() -> dict[str, object] | None:
    dsn = get_settings().database_dsn.replace("postgresql+asyncpg://", "postgresql://")
    try:
        conn = await asyncpg.connect(dsn)
    except Exception:
        return None
    try:
        rows = await conn.fetch(
            "select table_name from information_schema.tables "
            "where table_schema='public' and table_type='BASE TABLE' order by 1"
        )
        live_tables = [r[0] for r in rows if r[0] != "alembic_version"]
        columns = await conn.fetchval(
            "select count(*) from information_schema.columns "
            "where table_schema='public' and table_name<>'alembic_version'"
        )
        head = await conn.fetchval("select version_num from alembic_version")
        meta_tables = set(Base.metadata.tables.keys())
        return {
            "tables": len(live_tables),
            "columns": columns,
            "alembic_head": head,
            "live_only_tables": sorted(set(live_tables) - meta_tables),
            "metadata_only_tables": sorted(meta_tables - set(live_tables)),
        }
    finally:
        await conn.close()


def main() -> None:
    tables = []
    json_columns: list[str] = []
    defaults = 0
    onupdates: list[str] = []
    foreign_keys = 0
    unique_constraints = 0
    indexes = 0
    for table in sorted(Base.metadata.tables.values(), key=lambda t: t.name):
        t_json: list[str] = []
        t_defaults = 0
        t_onupdates: list[str] = []
        for column in table.columns:
            if column.default is not None or column.server_default is not None:
                defaults += 1
                t_defaults += 1
            if column.onupdate is not None:
                onupdates.append(f"{table.name}.{column.name}")
                t_onupdates.append(column.name)
            type_name = describe_type(column).upper()
            if "JSON" in type_name:
                json_columns.append(f"{table.name}.{column.name}:{describe_type(column)}")
                t_json.append(column.name)
        foreign_keys += len(table.foreign_keys)
        unique_constraints += len(table.constraints)
        indexes += len(table.indexes)
        tables.append(
            {
                "name": table.name,
                "columns": len(table.columns),
                "json_columns": t_json,
                "defaults": t_defaults,
                "onupdates": t_onupdates,
                "foreign_keys": len(table.foreign_keys),
            }
        )
    live = asyncio.run(live_counts())
    payload = {
        "source": "loom/backend SQLAlchemy Base.metadata + local PG16",
        "generated_at": datetime.now(UTC).isoformat(),
        "metadata": {
            "tables": len(Base.metadata.tables),
            "columns": sum(len(t.columns) for t in Base.metadata.tables.values()),
            "defaults": defaults,
            "onupdate_columns": onupdates,
            "json_columns": json_columns,
            "foreign_keys": foreign_keys,
            "unique_constraints": unique_constraints,
            "indexes": indexes,
        },
        "live_pg16": live,
        "tables": tables,
    }
    out = Path(__file__).resolve().parents[1] / "fixtures" / "sqlalchemy-inventory.json"
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(payload["metadata"], ensure_ascii=False, indent=2))
    print(json.dumps(payload["live_pg16"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
