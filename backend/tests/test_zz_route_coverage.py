"""Every API route must be exercised by the golden tests (runs last: test_zz_)."""
import pytest
from conftest import ROUTES_HIT

GOLDEN_MODULES = {"test_golden_api_read", "test_golden_api_write", "test_golden_integrations",
                  "test_golden_scheduler", "test_golden_importers", "test_golden_tools", "test_golden_privacy"}


def test_every_route_has_a_golden_test(request):
    ran = {item.module.__name__.rsplit(".", 1)[-1] for item in request.session.items}
    if not GOLDEN_MODULES <= ran:
        pytest.skip("route coverage needs the full golden suite in this run")
    from fastapi.routing import APIRoute

    from backend.main import app
    routes = {(m, r.path) for r in app.routes if isinstance(r, APIRoute) and r.path.startswith("/api")
              for m in r.methods if m != "HEAD"}
    missing = sorted(routes - ROUTES_HIT)
    assert not missing, f"routes without a golden test: {missing}"
