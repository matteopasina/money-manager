"""The local server: uvicorn backend.main:app (SQLite file, sync thread)."""
import logging

from backend.app import create_app
from backend.config import Settings
from backend.container import Container
from backend.services import usage as usage_service


class _RedactMovementQueries(logging.Filter):
    """Strip query strings (bbox, place keys) from /api/movements access-log lines:
    location data must not end up in logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str) and args[2].startswith("/api/movements"):
            record.args = (*args[:2], args[2].split("?", 1)[0], *args[3:])
        return True


logging.getLogger("uvicorn.access").addFilter(_RedactMovementQueries())

app = create_app()
app.state.container = Container(Settings.from_env())


@app.on_event("startup")
def startup():
    container = app.state.container
    container.init_db()
    usage_service.purge_old(container)
    container.sync_scheduler.start()


@app.on_event("shutdown")
def shutdown():
    app.state.container.sync_scheduler.stop()
