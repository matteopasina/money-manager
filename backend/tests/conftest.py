import os
import tempfile

import pytest

# Safety net: anything that builds a container from the environment during the
# tests gets a throwaway path, never ./finances.db.
os.environ["DB_PATH"] = os.path.join(tempfile.mkdtemp(prefix="fuoco-tests-"), "unused.db")


def pytest_collection_modifyitems(config, items):
    if os.environ.get("FUOCO_TEST_D1"):
        skip = pytest.mark.skip(reason="legacy SQLite upgrade: D1 starts from the migration files")
        for item in items:
            if "sqlite_only" in item.keywords:
                item.add_marker(skip)


def use_database(monkeypatch, path: str):
    """Point the app (and the module-level DB helpers) at `path` for one test."""
    import dbhelpers as db

    from backend.config import Settings
    from backend.container import Container
    from backend.main import app
    if os.environ.get("FUOCO_TEST_D1"):
        # The whole suite against the D1 adapter (make test-d1): the schema is
        # applied first, as `wrangler d1 migrations apply` does on Cloudflare.
        from fake_d1 import FakeD1

        from backend.cloudflare.d1 import D1Database
        if not os.path.exists(path):
            Container(Settings(db_path=path)).init_db()
        container = Container(Settings(db_path=path), database=D1Database(FakeD1(path), lambda value: value))
    else:
        container = Container(Settings(db_path=path))
    monkeypatch.setitem(app.state._state, "container", container)
    monkeypatch.setattr(db, "_container", container)
    from backend import mcp_server
    monkeypatch.setattr(mcp_server, "_container", container)
    return container


@pytest.fixture
def tmp_db(monkeypatch, tmp_path):
    """Provide a fresh, initialised temporary SQLite database for each test."""
    db_file = str(tmp_path / "test.db")
    import dbhelpers as db
    use_database(monkeypatch, db_file)
    db.init_db()
    return db_file


@pytest.fixture
def client(tmp_db):
    """FastAPI TestClient wired to the temporary database."""
    from fastapi.testclient import TestClient

    from backend.main import app
    return TestClient(app)


# ── Golden snapshots (characterisation tests for the backend refactor) ─────────
#
# The demo DB from scripts/seed_demo_db.py (invented data only) is built once
# per session with "today" frozen, then copied for every test. Responses are
# compared exactly against JSON files in backend/tests/snapshots/. A missing
# snapshot is written and the test fails, so new files never appear silently;
# UPDATE_SNAPSHOTS=1 rewrites them all (only when a contract change is intended).

import importlib.util
import json
import random
import shutil
from datetime import date
from pathlib import Path

FROZEN_NOW = "2026-11-15 12:00:00"      # UTC; the demo data's "today"
SNAPSHOT_DIR = Path(__file__).parent / "snapshots"
ROOT = Path(__file__).resolve().parents[2]
ROUTES_HIT: set[tuple[str, str]] = set()


def _load_seeder():
    spec = importlib.util.spec_from_file_location("seed_demo_db", ROOT / "scripts" / "seed_demo_db.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.TODAY = date.fromisoformat(FROZEN_NOW[:10])
    module.rng = random.Random(42)
    return module


@pytest.fixture(scope="session")
def demo_template(tmp_path_factory):
    import contextlib
    import io as _io

    from freezegun import freeze_time
    _preload()
    path = str(tmp_path_factory.mktemp("demo") / "demo.db")
    with freeze_time(FROZEN_NOW), contextlib.redirect_stdout(_io.StringIO()):
        _load_seeder().build(path)
    return path


def _preload() -> None:
    """Import heavy modules before freezing time: freezegun swaps `date` and
    breaks class definitions (pydantic.v1 inside litellm) created while frozen."""
    import litellm  # noqa: F401

    from backend import (
        main,  # noqa: F401
        mcp_server,  # noqa: F401
    )


@pytest.fixture
def frozen():
    from freezegun import freeze_time
    _preload()
    with freeze_time(FROZEN_NOW) as frozen_time:
        yield frozen_time


@pytest.fixture
def demo_db(demo_template, tmp_path, monkeypatch):
    path = str(tmp_path / "demo.db")
    shutil.copy(demo_template, path)
    use_database(monkeypatch, path)
    return path


def _route_of(app, method: str, path: str) -> str | None:
    from starlette.routing import Match
    scope = {"type": "http", "path": path, "method": method, "root_path": ""}
    for route in app.router.routes:
        match, _ = route.matches(scope)
        if match == Match.FULL:
            return getattr(route, "path", None)
    return None


@pytest.fixture
def api(demo_db, frozen):
    """TestClient on a fresh copy of the demo DB, with time frozen. Records
    which routes were exercised (checked by test_zz_route_coverage.py)."""
    from urllib.parse import urlsplit

    from fastapi.testclient import TestClient

    from backend.main import app

    class RecordingClient(TestClient):
        def request(self, method, url, *args, **kwargs):
            route = _route_of(app, method.upper(), urlsplit(str(url)).path)
            if route:
                ROUTES_HIT.add((method.upper(), route))
            return super().request(method, url, *args, **kwargs)

    return RecordingClient(app)


def _canonical(value):
    return json.loads(json.dumps(value, sort_keys=True, default=str))


class Snapshot:
    def __init__(self, group: str):
        self.dir = SNAPSHOT_DIR / group

    def check(self, name: str, value, normalise=None) -> None:
        path = self.dir / f"{name}.json"
        actual = _canonical(value)
        if normalise:
            actual = normalise(actual)
        if os.environ.get("UPDATE_SNAPSHOTS") == "1" or not path.exists():
            existed = path.exists()
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(actual, indent=1, sort_keys=True, ensure_ascii=False) + "\n")
            if not existed and os.environ.get("UPDATE_SNAPSHOTS") != "1":
                pytest.fail(f"new snapshot written: {path.relative_to(SNAPSHOT_DIR)} — review and re-run")
            return
        expected = json.loads(path.read_text())
        if actual != expected:
            import difflib
            dump = lambda v: json.dumps(v, indent=1, sort_keys=True, ensure_ascii=False).splitlines()  # noqa: E731
            diff = "\n".join(list(difflib.unified_diff(dump(expected), dump(actual), "expected", "actual", lineterm=""))[:80])
            pytest.fail(f"snapshot mismatch: {path.relative_to(SNAPSHOT_DIR)}\n{diff}", pytrace=False)

    def response(self, name: str, response, normalise=None) -> None:
        """Status code + body (JSON when the response is JSON, text otherwise)."""
        ctype = response.headers.get("content-type", "")
        body = response.json() if ctype.startswith("application/json") else response.text
        self.check(name, {"status": response.status_code, "content_type": ctype, "body": body},
                   normalise=(lambda v: {**v, "body": normalise(v["body"])}) if normalise else None)


def sort_review_ties(review: dict) -> dict:
    """monthly_review orders category_changes from a set: ties on `change`
    come out in hash-seed order. Pin the values, not the tie order."""
    if isinstance(review, dict) and "category_changes" in review:
        review = {**review, "category_changes": sorted(review["category_changes"],
                                                       key=lambda c: (-c["change"], c["category"]))}
    return review


@pytest.fixture
def snapshot(request):
    group = Path(request.node.fspath).stem.removeprefix("test_golden_").removeprefix("test_")
    return Snapshot(group)


# ── Network fakes: no test ever reaches the internet ──────────────────────────

class FakeWeb:
    """Canned HTTP responses by method + URL prefix, for httpx and urllib.
    Several responses for one prefix are served in order; the last one repeats.
    Any request without a canned response fails the test."""

    def __init__(self):
        self.routes: list[dict] = []
        self.calls: list[dict] = []

    def reset(self):
        """Forget canned responses (keeps the call log)."""
        self.routes.clear()
        return self

    def add(self, method, prefix, *, status=200, json=None, text=None, error=None):
        # A response that already served a call (and was repeating as the last
        # one) is replaced, so "add, call, add, call" reads top to bottom.
        self.routes = [r for r in self.routes
                       if not (r.get("used") and r["method"] == method and r["prefix"] == prefix)]
        self.routes.append({"method": method, "prefix": prefix, "status": status,
                            "json": json, "text": text, "error": error})
        return self

    def _take(self, method, url):
        matches = [r for r in self.routes if r["method"] == method and url.startswith(r["prefix"])]
        if not matches:
            raise AssertionError(f"unexpected {method} {url}")
        route = matches[0]
        if len(matches) > 1:
            self.routes.remove(route)
        else:
            route["used"] = True
        return route

    @staticmethod
    def _body(route) -> bytes:
        if route["text"] is not None:
            return route["text"].encode()
        return json.dumps(route["json"] if route["json"] is not None else {}).encode()

    def httpx_call(self, method):
        import httpx

        def call(url, headers=None, params=None, json=None, timeout=None, **_kw):
            entry = {"lib": "httpx", "method": method, "url": url}
            if params is not None:
                entry["params"] = dict(params)
            if json is not None:
                entry["json"] = json
            entry["auth"] = bool(headers and str(headers.get("Authorization", "")).startswith("Bearer "))
            self.calls.append(entry)
            route = self._take(method, url)
            if route["error"]:
                raise route["error"]
            return httpx.Response(route["status"], content=self._body(route),
                                  headers={"content-type": "application/json"},
                                  request=httpx.Request(method, url))
        return call

    def urlopen(self, req, timeout=None, **_kw):
        import io as _io
        import urllib.error
        url = req if isinstance(req, str) else req.full_url
        self.calls.append({"lib": "urllib", "method": "GET", "url": url})
        route = self._take("GET", url)
        if route["error"]:
            raise route["error"]
        if route["status"] >= 400:
            raise urllib.error.HTTPError(url, route["status"], "error", {}, _io.BytesIO(self._body(route)))

        class _Resp(_io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False
        return _Resp(self._body(route))


@pytest.fixture
def fake_web(monkeypatch):
    import time as _time
    import urllib.request

    import httpx
    web = FakeWeb()
    monkeypatch.setattr(httpx, "get", web.httpx_call("GET"))
    monkeypatch.setattr(httpx, "post", web.httpx_call("POST"))
    monkeypatch.setattr(urllib.request, "urlopen", web.urlopen)
    monkeypatch.setattr(_time, "sleep", lambda _s: None)
    return web
