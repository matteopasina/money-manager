"""Interactive Brokers through the Flex Web Service: one query for cash
transactions and trades, one for NAV. A report is requested, then polled
until IB has generated it. The token travels in the URL: never log or echo it."""
from __future__ import annotations

import time
import xml.etree.ElementTree as ET
from typing import TYPE_CHECKING

from backend.adapters.interactive_brokers import IBBalancesAdapter, IBTransactionsAdapter
from backend.categoriser import categorise
from backend.errors import IntegrationError
from backend.integrations.base import account_or_error, account_setting, int_setting, run_steps
from backend.ports import HttpStatusError, TransportError

if TYPE_CHECKING:
    from backend.container import Container

SEND_URL = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest"
_RETRY_STATUSES = {408, 429, 500, 502, 503, 504}


def raise_flex_error(root: ET.Element) -> None:
    code = root.findtext("ErrorCode") or "unknown"
    message = root.findtext("ErrorMessage") or "Unexpected IB response"
    if code in {"1012", "1015"}:
        raise IntegrationError(400, f"IB token is expired or invalid ({code}). Replace the Flex Web Service token in Connections.")
    raise IntegrationError(503 if code in {"1001", "1009", "1021"} else 400, f"IB API ({code}): {message}")


class IBFlexIntegration:
    id, name = "ib", "Interactive Brokers"

    def __init__(self, c: Container):
        self.c = c

    def _read(self, url: str) -> str:
        """Retry transient reads, keeping the same report reference when polling."""
        for attempt in range(3):
            try:
                return self.c.http.read(url, timeout=30).decode()
            except HttpStatusError as exc:
                if exc.status not in _RETRY_STATUSES:
                    raise IntegrationError(502, f"IB API returned HTTP {exc.status}") from None
            except TransportError:
                pass
            if attempt < 2:
                time.sleep(2 * (attempt + 1))
        raise IntegrationError(502, "IB API is temporarily unreachable or timed out after 3 attempts. Please retry shortly.")

    def fetch_statement(self, token: str, query_id: str) -> str:
        # Report generation can fail transiently even with a valid token.
        for attempt in range(3):
            try:
                return self._fetch_once(token, query_id)
            except IntegrationError as exc:
                if exc.status_code != 503 or attempt == 2:
                    raise
                time.sleep(2 * (attempt + 1))
        raise AssertionError("unreachable")

    def _fetch_once(self, token: str, query_id: str) -> str:
        root = ET.fromstring(self._read(f"{SEND_URL}?t={token}&q={query_id}&v=3"))
        if root.findtext("Status") != "Success":
            raise_flex_error(root)
        ref_code = root.findtext("ReferenceCode")
        get_base = root.findtext("Url") or root.findtext("url")
        if not ref_code or not get_base:
            raise IntegrationError(502, "IB API returned an unexpected response format")
        # Older responses can still advertise the legacy servlet endpoint.
        get_base = get_base.replace("/Universal/servlet/FlexStatementService.GetStatement",
                                    "/AccountManagement/FlexWebService/GetStatement")
        poll_url = f"{get_base}?q={ref_code}&t={token}&v=3"
        for attempt in range(12):    # IB typically takes 1-5 seconds
            time.sleep(1 if attempt == 0 else 2)
            body = self._read(poll_url)
            root = ET.fromstring(body)
            if root.tag == "FlexQueryResponse":
                return body
            if root.findtext("ErrorCode") == "1019":
                continue  # "Statement generation in progress"
            raise_flex_error(root)
        raise IntegrationError(504, "IB statement generation timed out after 25 seconds")

    def _statement(self, query_setting: str, missing: str) -> bytes:
        token = self.c.app_settings.get("ib_token", "").strip()
        query_id = self.c.app_settings.get(query_setting, "").strip()
        if not token or not query_id:
            raise IntegrationError(400, missing)
        return self.fetch_statement(token, query_id).encode()

    def sync_transactions(self, account_id: int) -> dict:
        xml = self._statement("ib_transactions_query_id", "Set IB token and transactions query ID in Settings first")
        account = account_or_error(self.c, account_id)
        rules = self.c.categories.rules()
        txns = IBTransactionsAdapter(self.c.clock).parse(xml, account_id, account.currency,
                                                           self.c.app_settings.base_currency(), self.c.fx.rate,
                                                           categorise=lambda desc, ref: categorise(desc, ref, rules))
        inserted, skipped = self.c.transactions.insert([vars(t) for t in txns])
        return {"inserted": inserted, "skipped": skipped}

    def sync_nav(self, account_id: int) -> dict:
        xml = self._statement("ib_nav_query_id", "Set IB token and NAV query ID in Settings first")
        account = account_or_error(self.c, account_id)
        balances = IBBalancesAdapter(self.c.clock).parse(xml, account_id, account.currency,
                                                           self.c.app_settings.base_currency(), self.c.fx.rate)
        inserted = self.c.balances.upsert([(b.account_id, b.date, b.amount_native, b.amount_base) for b in balances])
        return {"inserted": inserted, "skipped": 0}

    def is_configured(self) -> bool:
        return all([self.c.app_settings.get("ib_token", "").strip(),
                    self.c.app_settings.get("ib_transactions_query_id", "").strip(),
                    self.c.app_settings.get("ib_nav_query_id", "").strip(),
                    int_setting(self.c, "ib_account_id")])

    def sync(self) -> str:
        account_id = account_setting(self.c, "ib_account_id")
        return run_steps([("Transactions", lambda: self.sync_transactions(account_id)),
                          ("NAV", lambda: self.sync_nav(account_id))])
