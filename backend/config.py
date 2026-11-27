"""Process settings, read once from the environment at startup."""
from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    db_path: str = "finances.db"

    @property
    def key_path(self) -> str:
        """Fernet key for secret settings, kept next to the DB (0600)."""
        return self.db_path + ".key"

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(db_path=os.environ.get("DB_PATH", "finances.db"))
