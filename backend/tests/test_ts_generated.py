"""The TypeScript Worker (worker-ts/) seeds the same defaults: its generated
copy must match backend/db/seed.py (regenerate: scripts/export_ts_seed.py)."""
import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_ts_seed_is_current():
    spec = importlib.util.spec_from_file_location("export_ts_seed", ROOT / "scripts" / "export_ts_seed.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.OUT.read_text() == module.render(), "run scripts/export_ts_seed.py"
    assert module.USAGE_OUT.read_text() == module.render_usage(), "run scripts/export_ts_seed.py"
    assert module.TOOLS_OUT.read_text() == module.render_tools(), "run scripts/export_ts_seed.py"
    assert module.NAMES_OUT.read_text() == module.render_country_names(), "run scripts/export_ts_seed.py"
