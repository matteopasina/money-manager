"""Write the aggregated usage summary as markdown, to start the next UX review from data.

    .venv/bin/python scripts/usage_report.py            # last 90 days → usage-reports/
    .venv/bin/python scripts/usage_report.py --days 180 --stdout

Reads DB_PATH (default finances.db). Output is aggregated — no amounts, names,
free text or coordinates — but it describes how you use the app, so
usage-reports/ is gitignored. The same report is served at GET /api/usage/summary.md
and downloadable from Impostazioni → Utilizzo.
"""
from __future__ import annotations

import argparse
import os
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import database as db  # noqa: E402
from backend.config import Settings  # noqa: E402
from backend.container import Container  # noqa: E402
from backend import usage_tools  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--days", type=int, default=90)
    parser.add_argument("--stdout", action="store_true", help="print instead of writing a file")
    args = parser.parse_args()
    path = os.environ.get("DB_PATH", str(ROOT / "finances.db"))
    if not Path(path).exists():
        sys.exit(f"No database at {path}")
    db.configure(Container(Settings(db_path=path)))
    db.init_db()  # creates ui_events if the app hasn't been started since the upgrade
    report = usage_tools.summary_markdown(args.days)
    if args.stdout:
        print(report)
        return
    out = ROOT / "usage-reports" / f"usage-summary-{date.today().isoformat()}.md"
    out.parent.mkdir(exist_ok=True)
    out.write_text(report, encoding="utf-8")
    print(f"Wrote {out.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
