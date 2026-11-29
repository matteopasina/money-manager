"""Cloudflare Access check for the Worker: the app has no login of its own, so
every /api request must carry a valid Access token (Cf-Access-Jwt-Assertion)
for this application. Without ACCESS_TEAM_DOMAIN and ACCESS_AUD configured the
Worker refuses all API requests (fail closed); ALLOW_UNAUTHENTICATED=true is
for `wrangler dev` on your own machine only."""
from __future__ import annotations

import time
from typing import Any

import jwt

from backend.ports import HttpClient

_CACHE_SECONDS = 3600


class AccessVerifier:
    def __init__(self, http: HttpClient, team_domain: str, audience: str):
        self.http = http
        self.team_domain = team_domain.removeprefix("https://").rstrip("/")
        self.audience = audience
        self._keys: Any = None
        self._fetched_at = 0.0

    def _jwks(self, refresh: bool = False):
        if refresh or self._keys is None or time.time() - self._fetched_at > _CACHE_SECONDS:
            data = self.http.get(f"https://{self.team_domain}/cdn-cgi/access/certs", timeout=10).json()
            self._keys = jwt.PyJWKSet.from_dict(data)
            self._fetched_at = time.time()
        return self._keys

    def _key_for(self, token: str):
        kid = jwt.get_unverified_header(token).get("kid")
        for refresh in (False, True):   # a rotated key: fetch the set once more
            for key in self._jwks(refresh).keys:
                if key.key_id == kid:
                    return key.key
        raise jwt.InvalidKeyError("unknown signing key")

    def verify(self, token: str | None) -> bool:
        if not token:
            return False
        try:
            jwt.decode(token, self._key_for(token), algorithms=["RS256"], audience=self.audience,
                       issuer=f"https://{self.team_domain}")
        except Exception:
            return False
        return True
