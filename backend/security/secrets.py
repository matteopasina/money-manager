"""Credential settings are encrypted at rest (Fernet) with a key kept in a
separate 0600 file next to the DB, so a copied finances.db alone is useless.
The settings API masks them: they are write-only from the browser."""
from __future__ import annotations

import os
from typing import Protocol

from cryptography.fernet import Fernet, InvalidToken

SECRET_SETTINGS = {
    "enablebanking_private_key",
    "binance_api_secret",
    "ib_token",
    "llm_api_key",
}
SECRET_MASK = "__secret__"  # placeholder the API returns instead of the value
_ENC_PREFIX = "enc:"


class SecretStore(Protocol):
    def encrypt(self, value: str) -> str: ...
    def decrypt(self, stored: str) -> str: ...
    def is_encrypted(self, stored: str) -> bool: ...


class FernetSecretStore:
    """The key lives in a 0600 file beside the DB locally; on Cloudflare it is
    the FERNET_KEY Worker secret (from_key), so values encrypted locally stay
    readable after an import into D1."""

    def __init__(self, key_path: str):
        self.key_path = key_path
        self._fernet: Fernet | None = None

    @classmethod
    def from_key(cls, key: str | bytes) -> FernetSecretStore:
        store = cls(key_path="")
        store._fernet = Fernet(key.strip() if isinstance(key, bytes) else key.strip().encode())
        return store

    def _get(self) -> Fernet:
        """Load (or create on first use) the key stored beside the DB."""
        if self._fernet is None:
            if os.path.exists(self.key_path):
                with open(self.key_path, "rb") as f:
                    key = f.read().strip()
            else:
                key = Fernet.generate_key()
                fd = os.open(self.key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "wb") as f:
                    f.write(key)
            self._fernet = Fernet(key)
        return self._fernet

    def encrypt(self, value: str) -> str:
        return _ENC_PREFIX + self._get().encrypt(value.encode()).decode()

    def decrypt(self, stored: str) -> str:
        if not stored.startswith(_ENC_PREFIX):
            return stored  # legacy plaintext (migrated on startup)
        try:
            return self._get().decrypt(stored[len(_ENC_PREFIX):].encode()).decode()
        except (InvalidToken, ValueError):
            return ""  # key file lost/replaced — treat as unset rather than crash

    def is_encrypted(self, stored: str) -> bool:
        return stored.startswith(_ENC_PREFIX)
