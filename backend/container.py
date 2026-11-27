"""Composition root: builds the app's dependencies once, from Settings."""
from __future__ import annotations

from backend.config import Settings
from backend.db.connection import Database


class Container:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.database = Database(settings.db_path)
