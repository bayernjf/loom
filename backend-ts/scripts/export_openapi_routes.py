#!/usr/bin/env python3
"""Export Loom FastAPI OpenAPI method+path baseline for L0 T4."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app.main import app  # noqa: E402

HTTP_METHODS = {"get", "post", "put", "patch", "delete", "options", "head", "trace"}


def main() -> None:
    spec = app.openapi()
    routes: list[dict[str, str]] = []
    for path, methods in sorted(spec.get("paths", {}).items()):
        for method in sorted(m.lower() for m in methods if m.lower() in HTTP_METHODS):
            routes.append({"method": method.upper(), "path": path})
    payload = {
        "source": "loom/backend FastAPI app.openapi()",
        "path_count": len({route["path"] for route in routes}),
        "operation_count": len(routes),
        "methods": sorted({route["method"] for route in routes}),
        "routes": routes,
    }
    out = Path(__file__).resolve().parents[1] / "fixtures" / "openapi-routes.json"
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {out} ({payload['path_count']} paths / {payload['operation_count']} operations)")


if __name__ == "__main__":
    main()
