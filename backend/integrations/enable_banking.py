"""Live bank sync through Enable Banking (PSD2 AIS — read-only: balances and
transactions, never payments). https://enablebanking.com/docs/api/reference/

One registered application (App ID + RS256 private key, `enablebanking_*`
settings) connects to many banks; each bank keeps its own session and
account UID under `<bank>_eb_*`. Enable Banking's self-serve "restricted
production" mode reads accounts the developer links themselves, with no
business/KYB process.

Setup per bank, in Connections: look up the institution, save it, "Connect"
→ authorise at the bank → redirected back with `?code=…&state=<bank>`, which
the frontend exchanges. Then sync on demand or let the scheduler do it.
"""
from __future__ import annotations

import hashlib
import logging
import time
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING

import jwt

from backend.categoriser import categorise
from backend.errors import IntegrationError
from backend.integrations.base import account_or_error, account_setting, int_setting, run_steps, to_base
from backend.ports import TransportError

if TYPE_CHECKING:
    from backend.container import Container

logger = logging.getLogger(__name__)
API = "https://api.enablebanking.com"
_RETRY_STATUSES = {408, 429, 500, 502, 503, 504}
_EXPIRED_CODES = {"EXPIRED_SESSION", "CLOSED_SESSION", "SESSION_DOES_NOT_EXIST"}


@dataclass(frozen=True)
class Bank:
    id: str                       # settings prefix and OAuth `state`
    name: str
    country: str                  # default institution lookup
    search: str
    # BBVA: Enable Banking sends Spanish descriptions while the historical
    # Excel imports were Italian, so the same transaction dodges the (date,
    # description, amount) dedup key. `<bank>_eb_tx_date_from` stops a sync
    # from re-fetching the Excel-covered period.
    tx_date_floor: bool = False


REVOLUT = Bank("revolut", "Revolut", "LT", "revolut")
BBVA = Bank("bbva", "BBVA", "IT", "bbva", tx_date_floor=True)


def _error(response) -> IntegrationError:
    try:
        payload = response.json()
    except ValueError:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    code = payload.get("error")
    message = payload.get("message") or "The banking service could not complete the request"
    return IntegrationError(502, f"Enable Banking {response.status_code}: {message}" + (f" ({code})" if code else ""),
                            code=code)


_UNREACHABLE = "Enable Banking is temporarily unreachable. Try again shortly."


class EnableBankingClient:
    def __init__(self, c: Container):
        self.c = c
        self._token: tuple[str, str, int] | None = None   # (credentials fingerprint, JWT, expiry)

    def headers(self) -> dict:
        """Authorization: a short-lived RS256 JWT signed with the application key.
        A token is reused until 5 minutes before it expires: RSA signing is the
        costliest step of a bank call inside a Worker."""
        app_id = self.c.app_settings.get("enablebanking_application_id", "").strip()
        private_key = self.c.app_settings.get("enablebanking_private_key", "").strip()
        if not app_id or not private_key:
            raise IntegrationError(400, "Set Enable Banking Application ID and Private Key first")
        now = int(self.c.clock.now().timestamp())
        fingerprint = hashlib.sha256(f"{app_id}\n{private_key}".encode()).hexdigest()
        if self._token and self._token[0] == fingerprint and now < self._token[2] - 300:
            return {"Authorization": f"Bearer {self._token[1]}", "Content-Type": "application/json"}
        try:
            token = jwt.encode({"iss": "enablebanking.com", "aud": "api.enablebanking.com", "iat": now, "exp": now + 3600},
                               private_key, algorithm="RS256", headers={"kid": app_id})
        except Exception as e:
            raise IntegrationError(400, f"Could not sign Enable Banking JWT — check the private key format: {e}") from e
        self._token = (fingerprint, token, now + 3600)
        return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}

    def get(self, path: str, params: dict | None = None):
        # Reads are safe to retry; authorisation code exchanges (post) are single-use.
        for attempt in range(3):
            try:
                r = self.c.http.get(f"{API}{path}", headers=self.headers(), params=params, timeout=15)
            except TransportError:
                if attempt == 2:
                    raise IntegrationError(503, _UNREACHABLE) from None
            else:
                if r.status_code not in _RETRY_STATUSES or attempt == 2:
                    break
            time.sleep(0.5 * (attempt + 1))
        if not r.is_success:
            raise _error(r)
        return r.json()

    def post(self, path: str, body: dict):
        try:
            r = self.c.http.post(f"{API}{path}", headers=self.headers(), json=body, timeout=15)
        except TransportError:
            raise IntegrationError(503, _UNREACHABLE) from None
        if not r.is_success:
            raise _error(r)
        return r.json()

    def transactions(self, uid: str, date_from: str, date_to: str) -> list[dict]:
        """The whole inclusive date range, fetched before anything is imported."""
        params = {"date_from": date_from, "date_to": date_to}
        rows, seen = [], set()
        while True:
            data = self.get(f"/accounts/{uid}/transactions", params.copy())
            rows.extend(data.get("transactions", []))
            key = data.get("continuation_key")
            if not key:
                return rows
            if key in seen:
                raise IntegrationError(502, "Enable Banking repeated a transactions page. Please retry the sync.")
            seen.add(key)
            params["continuation_key"] = key


class EnableBankingIntegration:
    def __init__(self, bank: Bank, c: Container, client: EnableBankingClient):
        self.bank, self.c, self.client = bank, c, client
        self.id, self.name = bank.id, bank.name

    def _setting(self, name: str) -> str:
        return self.c.app_settings.get(f"{self.bank.id}_eb_{name}", "").strip()

    def aspsps(self, country: str, search: str) -> list[dict]:
        data = self.client.get("/aspsps", {"country": country.upper()})
        return [{"name": a["name"], "country": a["country"]} for a in data.get("aspsps", [])
                if search.lower() in a.get("name", "").lower()]

    def connect(self, redirect_uri: str) -> dict:
        name, country = self._setting("aspsp_name"), self._setting("aspsp_country")
        if not name or not country:
            raise IntegrationError(400, f"Look up and save the {self.bank.name} institution first")
        valid_until = (self.c.clock.now() + timedelta(days=180)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        data = self.client.post("/auth", {
            "aspsp": {"name": name, "country": country}, "access": {"valid_until": valid_until},
            "state": self.bank.id, "redirect_url": redirect_uri, "psu_type": "personal",
        })
        return {"url": data["url"]}

    def exchange_code(self, code: str) -> dict:
        data = self.client.post("/sessions", {"code": code})
        accounts = data.get("accounts", [])
        self.c.app_settings.set(f"{self.bank.id}_eb_session_id", data["session_id"])
        if accounts:
            self.c.app_settings.set(f"{self.bank.id}_eb_account_uid", accounts[0]["uid"])
        return {"session_id": data["session_id"],
                "accounts": [{"uid": a["uid"], "name": a.get("name", ""), "currency": a.get("currency", "")}
                             for a in accounts]}

    def link_status(self) -> dict:
        session_id = self._setting("session_id")
        if not session_id:
            return {"status": "not_connected"}
        try:
            data = self.client.get(f"/sessions/{session_id}")
        except IntegrationError as exc:
            # Credentials, rate limits and outages do not prove consent has expired.
            return {"status": "expired" if exc.code in _EXPIRED_CODES else "unknown", "message": str(exc)}
        status = data.get("status")
        if status != "AUTHORIZED":
            return {"status": "expired" if status in {"EXPIRED", "CLOSED", "REVOKED"} else "unknown"}
        return {"status": "active", "valid_until": data.get("access", {}).get("valid_until"),
                "account_uid": self._setting("account_uid"), "account_count": len(data.get("accounts", []))}

    def _linked_uid(self) -> str:
        uid = self._setting("account_uid")
        if not uid:
            raise IntegrationError(400, f"{self.bank.name} not linked — connect first in Connections")
        return uid

    def sync_transactions(self, account_id: int, days: int = 90) -> dict:
        account = account_or_error(self.c, account_id)
        uid = self._linked_uid()
        # Both ends are inclusive: 90 days means today plus 89 earlier days.
        today = self.c.clock.now().date()
        date_from = (today - timedelta(days=days - 1)).isoformat()
        if self.bank.tx_date_floor:
            floor = self._setting("tx_date_from")
            if floor and floor > date_from:
                date_from = floor
            if date_from > today.isoformat():
                raise IntegrationError(400, "The configured transaction start date is in the future")
        fetched = self.client.transactions(uid, date_from, today.isoformat())
        rules = self.c.categories.rules()
        rows = []
        for t in fetched:
            try:
                amt = t.get("transaction_amount", {})
                amount = float(amt.get("amount", 0))
                if amount == 0:
                    continue
                if t.get("credit_debit_indicator") == "DBIT":
                    amount = -amount
                currency = (amt.get("currency") or account.currency).upper()
                desc = " ".join(t.get("remittance_information") or []).strip() or f"{self.bank.name} transaction"
                ref = t.get("entry_reference") or t.get("transaction_id") or ""
                rows.append({
                    "account_id": account_id, "date": t.get("booking_date") or (t.get("transaction_date") or "")[:10],
                    "value_date": t.get("value_date"), "description": desc, "reference": ref, "amount": amount,
                    "amount_base": round(to_base(self.c, amount, currency), 4),
                    "category": categorise(desc, ref, rules), "balance": None, "notes": None,
                })
            except Exception as e:
                logger.warning("%s: skipping transaction: %s", self.bank.name, e)
        inserted, skipped = self.c.transactions.insert(rows)
        return {"inserted": inserted, "skipped": skipped}

    def sync_balances(self, account_id: int) -> dict:
        account = account_or_error(self.c, account_id)
        uid = self._linked_uid()
        balances = self.client.get(f"/accounts/{uid}/balances").get("balances", [])
        if not balances:
            raise IntegrationError(502, "No balance returned by Enable Banking")
        bal = next((b for b in balances if b.get("balance_type") == "CLBD"), balances[0])
        amount = float(bal["balance_amount"]["amount"])
        currency = (bal["balance_amount"].get("currency") or account.currency).upper()
        today = self.c.clock.now().strftime("%Y-%m-%d")
        inserted = self.c.balances.upsert([(account_id, today, amount, round(to_base(self.c, amount, currency), 4))])
        return {"inserted": inserted, "skipped": 0}

    def is_configured(self) -> bool:
        return bool(self.c.app_settings.get("enablebanking_application_id", "").strip()
                    and self.c.app_settings.get("enablebanking_private_key", "").strip()
                    and self._setting("account_uid")
                    and int_setting(self.c, f"{self.bank.id}_account_id") is not None)

    def sync(self) -> str:
        account_id = account_setting(self.c, f"{self.bank.id}_account_id")
        return run_steps([("Transactions", lambda: self.sync_transactions(account_id, days=90)),
                          ("Balance", lambda: self.sync_balances(account_id))])
