"""Workers adapters without a Worker: fetch, the HTTP LLM client, Binance over
REST and the Cloudflare Access check. Network calls go to fakes; keys and
tokens are generated per run."""
import hashlib
import hmac
import json
from datetime import UTC, datetime
from types import SimpleNamespace
from urllib.parse import parse_qsl, urlsplit

import jwt
import pytest
import test_golden_integrations as golden
from test_golden_integrations import FakeBinanceClient, Flow, db_state, max_tx_id

from backend.cloudflare.access import AccessVerifier
from backend.cloudflare.binance_rest import API, BinanceRestClient
from backend.cloudflare.fetch import FetchHttpClient
from backend.cloudflare.llm import HttpLlmClient, LlmError, route
from backend.cloudflare.worker import ZonedClock
from backend.infra import LocalHttpClient
from backend.ports import HttpStatusError, TransportError

# ── fetch ─────────────────────────────────────────────────────────────────────


class FakeFetchResponse:
    def __init__(self, status, body: bytes, status_text="OK"):
        self.status, self.statusText, self.body = status, status_text, body


def test_fetch_client_get_post_read():
    calls = []

    def fetch(url, init):
        calls.append((url, init))
        if url.endswith("/missing"):
            return FakeFetchResponse(404, b"{}", "Not Found")
        if url.endswith("/down"):
            raise RuntimeError("TypeError: fetch failed")
        return FakeFetchResponse(200, json.dumps({"ok": True, "url": url}).encode())

    http = FetchHttpClient(fetch, lambda value: value, timeout_signal=lambda s: f"abort after {s}s")
    r = http.get("https://example.test/a?x=1", headers={"H": "v"}, params={"b": "2 3"})
    assert r.is_success and r.json()["url"] == "https://example.test/a?x=1&b=2+3"
    from backend.cloudflare.fetch import DEFAULT_USER_AGENT
    assert calls[-1][1] == {"method": "GET", "headers": {"H": "v", "User-Agent": DEFAULT_USER_AGENT},
                            "signal": "abort after 15s"}
    http.get("https://example.test/a", headers={"user-agent": "Mozilla/5.0"})
    assert calls[-1][1]["headers"] == {"user-agent": "Mozilla/5.0"}       # an explicit one is kept
    http.post("https://example.test/p", json={"k": 1}, timeout=5)
    assert calls[-1][1]["body"] == '{"k": 1}' and calls[-1][1]["headers"]["Content-Type"] == "application/json"
    assert http.read("https://example.test/r") .startswith(b'{"ok"')
    with pytest.raises(HttpStatusError, match="HTTP Error 404: Not Found") as err:
        http.read("https://example.test/missing")
    assert err.value.status == 404
    with pytest.raises(TransportError):
        http.get("https://example.test/down")


# ── LLM over HTTP ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize("model,base,name", [
    ("gemini/gemini-2.0-flash", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.0-flash"),
    ("claude-3-5-sonnet-20241022", "https://api.anthropic.com/v1", "claude-3-5-sonnet-20241022"),
    ("anthropic/claude-x", "https://api.anthropic.com/v1", "claude-x"),
    ("gpt-6-luna", "https://api.openai.com/v1", "gpt-6-luna"),
    ("openrouter/meta/llama", "https://openrouter.ai/api/v1", "meta/llama"),
])
def test_llm_routes_litellm_model_names(model, base, name):
    assert route(model) == (base, name)


def test_llm_client_speaks_openai_chat_completions(fake_web):
    fake_web.add("POST", "https://api.openai.com/v1/chat/completions", json={
        "choices": [{"finish_reason": "tool_calls", "message": {"content": None, "tool_calls": [
            {"id": "c1", "type": "function", "function": {"name": "get_schema", "arguments": "{}"}}]}}]})
    llm = HttpLlmClient(LocalHttpClient())
    response = llm.complete(model="gpt-6-luna", messages=[{"role": "user", "content": "hi"}], tools=[],
                            api_key="test-key", allowed_openai_params=["tool_choice"], reasoning_effort="none")
    call = fake_web.calls[-1]
    assert call["auth"] and call["json"]["model"] == "gpt-6-luna"
    assert "allowed_openai_params" not in call["json"] and "api_key" not in call["json"]
    tc = response.choices[0].message.tool_calls[0]
    assert (response.choices[0].finish_reason, tc.id, tc.function.name) == ("tool_calls", "c1", "get_schema")

    fake_web.add("POST", "https://api.openai.com/v1/chat/completions", status=401, json={"error": {"message": "bad key"}})
    with pytest.raises(LlmError, match="401: bad key"):
        llm.complete(model="gpt-6-luna", messages=[], api_key="test-key")


def test_llm_client_sends_nothing_without_a_key(fake_web):
    with pytest.raises(LlmError, match="API key"):
        HttpLlmClient(LocalHttpClient()).complete(model="gpt-6-luna", messages=[{"role": "user", "content": "x"}])
    assert fake_web.calls == []


# ── Binance over REST ─────────────────────────────────────────────────────────

_ENDPOINTS = {
    "get_deposit_history": ("GET", "/sapi/v1/capital/deposit/hisrec"),
    "get_withdraw_history": ("GET", "/sapi/v1/capital/withdraw/history"),
    "get_convert_trade_history": ("GET", "/sapi/v1/convert/tradeFlow"),
    "get_simple_earn_flexible_rewards_history": ("GET", "/sapi/v1/simple-earn/flexible/history/rewardsRecord"),
    "get_user_asset": ("POST", "/sapi/v3/asset/getUserAsset"),
    "get_account": ("GET", "/api/v3/account"),
    "get_all_tickers": ("GET", "/api/v3/ticker/price"),
}


def _serve_binance(fake_web, failing=()):
    fake_web.reset()
    replies = FakeBinanceClient("test-key", "test-secret")
    for method_name, (verb, path) in _ENDPOINTS.items():
        if method_name in failing:
            fake_web.add(verb, API + path, status=500, json={"code": -1, "msg": f"{method_name} unavailable"})
        else:
            fake_web.add(verb, API + path, json=getattr(replies, method_name)())


def test_binance_rest_signs_like_python_binance(fake_web):
    clock = SimpleNamespace(now=lambda: datetime(2026, 11, 15, 12, tzinfo=UTC))
    _serve_binance(fake_web)
    BinanceRestClient(LocalHttpClient(), clock, "test-key", "test-secret").get_deposit_history(startTime=123)
    url = fake_web.calls[-1]["url"]
    query = dict(parse_qsl(urlsplit(url).query))
    signature = query.pop("signature")
    stamp = str(int(clock.now().timestamp() * 1000))
    assert query == {"startTime": "123", "timestamp": stamp}
    assert signature == hmac.new(b"test-secret", f"startTime=123&timestamp={stamp}".encode(), hashlib.sha256).hexdigest()


def test_binance_flow_over_rest_matches_the_python_binance_snapshot(api, demo_db, fake_web, monkeypatch):
    """The golden Binance flow, with the Worker's REST client instead of python-binance."""
    import dbhelpers
    container = dbhelpers.container()
    monkeypatch.setattr(container, "binance_client",
                        lambda k, s: BinanceRestClient(container.http, container.clock, k, s))
    monkeypatch.setattr(golden, "DEMO_MAX_TX_ID", max_tx_id(demo_db))
    flow = Flow(api)
    _serve_binance(fake_web)
    flow("POST", "/api/binance/sync/transactions?account_id=5")
    flow.setting("binance_api_key", "test-key")
    flow.setting("binance_api_secret", "test-secret")
    flow("POST", "/api/binance/sync/transactions?account_id=999")
    flow("POST", "/api/binance/sync/transactions?account_id=5")
    flow("POST", "/api/binance/sync/transactions?account_id=5")
    flow("POST", "/api/binance/sync/portfolio?account_id=5")
    _serve_binance(fake_web, failing={"get_user_asset", "get_convert_trade_history"})
    flow("POST", "/api/binance/sync/portfolio?account_id=5")
    flow("POST", "/api/binance/sync/transactions?account_id=5")
    from conftest import SNAPSHOT_DIR
    expected = json.loads((SNAPSHOT_DIR / "integrations" / "binance.json").read_text())
    assert json.loads(json.dumps(flow.steps)) == expected["steps"]
    assert json.loads(json.dumps(db_state(demo_db, 5), default=str)) == expected["db"]


# ── Cloudflare Access ─────────────────────────────────────────────────────────


@pytest.fixture(scope="module")
def access_keys():
    from cryptography.hazmat.primitives.asymmetric import rsa
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    return key, {"keys": [jwk | {"kid": "k1", "alg": "RS256", "use": "sig"}]}


def _token(key, **claims):
    body = {"aud": ["test-aud"], "iss": "https://team.example.test", "exp": 4102444800, "iat": 1700000000} | claims
    return jwt.encode(body, key, algorithm="RS256", headers={"kid": "k1"})


def test_access_accepts_only_tokens_for_this_application(fake_web, access_keys):
    from cryptography.hazmat.primitives.asymmetric import rsa
    key, jwks = access_keys
    fake_web.add("GET", "https://team.example.test/cdn-cgi/access/certs", json=jwks)
    verifier = AccessVerifier(LocalHttpClient(), "team.example.test", "test-aud")
    assert verifier.verify(_token(key))
    assert not verifier.verify(None)
    assert not verifier.verify(_token(key, aud=["other-app"]))
    assert not verifier.verify(_token(key, iss="https://evil.example.test"))
    assert not verifier.verify(_token(key, exp=1700000001))
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    assert not verifier.verify(_token(other))
    assert not verifier.verify(jwt.encode({"aud": ["test-aud"]}, "secret", algorithm="HS256", headers={"kid": "k1"}))
    assert sum(1 for c in fake_web.calls if c["url"].endswith("/certs")) <= 3   # cached, refreshed on unknown keys


def test_worker_api_fails_closed_without_access(monkeypatch, tmp_db):
    """No ACCESS_* configured and no ALLOW_UNAUTHENTICATED: every /api request is refused."""
    import dbhelpers
    from fastapi.testclient import TestClient

    from backend.cloudflare import worker
    monkeypatch.setattr(worker, "_state", {"container": dbhelpers.container(), "access": None, "open": False})
    client = TestClient(worker.app)
    response = client.get("/api/accounts", headers={"cf-access-jwt-assertion": "forged"})
    assert (response.status_code, response.json()) == (403, {"detail": "Cloudflare Access is required"})
    monkeypatch.setitem(worker._state, "open", True)
    assert client.get("/api/accounts").status_code == 200


def test_zoned_clock_gives_the_local_day():
    clock = ZonedClock("Europe/Rome")
    assert clock.now().tzinfo is UTC
    assert clock.local_now().tzinfo is None
    assert clock.today() == clock.local_now().date()


def test_enable_banking_token_is_reused_until_near_expiry(tmp_db, monkeypatch):
    from datetime import timedelta

    import dbhelpers as db
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    pem = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    db.set_setting("enablebanking_application_id", "test-app")
    db.set_setting("enablebanking_private_key", pem)
    c = db.container()
    now = [datetime(2026, 11, 15, 12, tzinfo=UTC)]
    monkeypatch.setattr(c.clock, "now", lambda: now[0])
    signed = []
    real_encode = jwt.encode
    monkeypatch.setattr(jwt, "encode", lambda *a, **k: signed.append(1) or real_encode(*a, **k))
    client = c.banks["bbva"].client
    first = client.headers()
    assert client.headers() == first and len(signed) == 1
    now[0] += timedelta(minutes=56)                     # within 5 minutes of expiry: sign again
    assert client.headers() != first and len(signed) == 2
    db.set_setting("enablebanking_application_id", "other-app")
    client.headers()
    assert len(signed) == 3                             # new credentials, new token


def test_seed_marker_skips_reseeding_and_stays_out_of_settings(tmp_db):
    import dbhelpers as db

    from backend.db.seed import mark_seeded, seed_is_current
    c = db.container()
    with c.database.connect() as conn:
        assert not seed_is_current(conn)
        mark_seeded(conn)
        assert seed_is_current(conn)
    assert "_seed_version" not in c.app_settings.stored()


@pytest.mark.parametrize("pem_format", ["PKCS8", "TraditionalOpenSSL"])
def test_webcrypto_rs256_tokens_verify_like_pyjwt(pem_format):
    """The Worker's signer (crypto.subtle stood in by `cryptography`) yields a
    standard RS256 JWT that verifies with the public key."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding, rsa

    from backend.cloudflare.webcrypto import WebCryptoRs256
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(serialization.Encoding.PEM, getattr(serialization.PrivateFormat, pem_format),
                            serialization.NoEncryption()).decode()
    imported = []

    def import_key(der):            # what crypto.subtle.importKey("pkcs8", ...) accepts
        imported.append(der)
        return serialization.load_der_private_key(der, password=None)

    signer = WebCryptoRs256(import_key, lambda k, data: k.sign(data, padding.PKCS1v15(), hashes.SHA256()))
    payload = {"iss": "enablebanking.com", "aud": "api.enablebanking.com", "iat": 1700000000, "exp": 4102444800}
    token = signer(payload, pem, "test-app")
    claims = jwt.decode(token, key.public_key(), algorithms=["RS256"], audience="api.enablebanking.com")
    assert claims == payload and jwt.get_unverified_header(token)["kid"] == "test-app"
    signer(payload, pem, "test-app")
    assert len(imported) == 1      # the imported key is reused
