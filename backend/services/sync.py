"""Automatic account sync.

Each integration only syncs when it is *due*: `now - last successful sync >=
auto_sync_interval_hours`. sync_log is the cache — restarting within the
interval finds a fresh success and skips the network entirely. One
integration failing (e.g. an expired bank consent) never blocks the others;
the failure is recorded and shown in Connections.

Settings: auto_sync_enabled ("true"/"false"), auto_sync_interval_hours.
"""
from __future__ import annotations

import logging
import threading
from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from backend.errors import NotFound

if TYPE_CHECKING:
    from backend.container import Container
    from backend.integrations.base import Integration

logger = logging.getLogger(__name__)


class SyncService:
    def __init__(self, c: Container, integrations: list[Integration]):
        self.c = c
        self.integrations = integrations
        self._lock = threading.Lock()   # a manual "Sync now" must not overlap the timer tick

    def enabled(self) -> bool:
        return self.c.app_settings.get("auto_sync_enabled", "true") == "true"

    def interval(self) -> timedelta:
        try:
            hours = float(self.c.app_settings.get("auto_sync_interval_hours", "24"))
        except ValueError:
            hours = 24.0
        return timedelta(hours=max(hours, 1.0))

    def is_due(self, integration_id: str) -> bool:
        last = self.c.sync_log.last(integration_id, status="success")
        if last is None:
            return True
        return self.c.clock.now() - datetime.fromisoformat(last["ran_at"]) >= self.interval()

    def record(self, integration_id: str, status: str, message: str) -> None:
        self.c.sync_log.record(integration_id, status, message, self.c.clock.now().isoformat())

    def run_all(self, force: bool = False, *, only: str | None = None, limit: int | None = None) -> list[dict]:
        """Sync every configured integration that is due (or all, when forced).
        `only` syncs one integration; `limit` stops after that many actual syncs
        (the Worker's cron does one per run, to stay within one request's CPU)."""
        enabled = self.enabled()
        results: list[dict] = []
        if only is not None and only not in {i.id for i in self.integrations}:
            raise NotFound(f"Unknown integration: {only}")
        ran = 0
        with self._lock:
            for integration in self.integrations:
                iid, name = integration.id, integration.name
                if only is not None and iid != only:
                    continue
                if limit is not None and ran >= limit:
                    break
                if not integration.is_configured():
                    results.append({"id": iid, "name": name, "result": "not_configured"})
                    continue
                if not force and (not enabled or not self.is_due(iid)):
                    results.append({"id": iid, "name": name, "result": "up_to_date"})
                    continue
                ran += 1
                try:
                    message = integration.sync()
                    self.record(iid, "success", message)
                    results.append({"id": iid, "name": name, "result": "success", "message": message})
                    logger.info("Auto-sync %s: %s", iid, message)
                except Exception as e:
                    self.record(iid, "error", str(e)[:300])
                    results.append({"id": iid, "name": name, "result": "error", "message": str(e)[:300]})
                    logger.warning("Auto-sync %s failed: %s", iid, e)
        return results

    def status(self) -> dict:
        integrations = []
        for integration in self.integrations:
            last = self.c.sync_log.last(integration.id)
            last_success = self.c.sync_log.last(integration.id, status="success")
            configured = integration.is_configured()
            integrations.append({
                "id": integration.id, "name": integration.name, "configured": configured,
                "last_status": last["status"] if last else None,
                "last_message": last["message"] if last else None,
                "last_run_at": last["ran_at"] if last else None,
                "last_success_at": last_success["ran_at"] if last_success else None,
                "due": configured and self.is_due(integration.id),
            })
        return {"enabled": self.enabled(),
                "interval_hours": float(self.c.app_settings.get("auto_sync_interval_hours", "24")),
                "integrations": integrations}
