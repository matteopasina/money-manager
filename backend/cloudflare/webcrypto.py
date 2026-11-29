"""RS256 JWTs signed with the Workers runtime's WebCrypto (native code), for the
Enable Banking API. PyJWT signs through the `cryptography` package, which in a
Python Worker runs as WebAssembly and costs about a second of CPU per token."""
from __future__ import annotations

import base64
import json
import re
from collections.abc import Callable
from functools import lru_cache
from typing import Any


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


@lru_cache(maxsize=4)
def pkcs8_der(pem: str) -> bytes:
    """WebCrypto imports PKCS#8 only; a PKCS#1 ("RSA PRIVATE KEY") PEM is converted once."""
    body = re.sub(r"-----[A-Z ]+-----|\s", "", pem)
    der = base64.b64decode(body)
    if "BEGIN RSA PRIVATE KEY" in pem:
        from cryptography.hazmat.primitives import serialization
        key = serialization.load_der_private_key(der, password=None)
        der = key.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption())
    return der


def signing_input(payload: dict, kid: str) -> bytes:
    header = {"alg": "RS256", "kid": kid, "typ": "JWT"}
    return (_b64url(json.dumps(header, separators=(",", ":")).encode()) + "."
            + _b64url(json.dumps(payload, separators=(",", ":")).encode())).encode()


class WebCryptoRs256:
    """`sign(der, data) -> signature bytes` wraps crypto.subtle (see worker.py);
    imported keys are cached per isolate."""

    def __init__(self, import_key: Callable[[bytes], Any], sign: Callable[[Any, bytes], bytes]):
        self._import_key = import_key
        self._sign = sign
        self._keys: dict[bytes, Any] = {}

    def __call__(self, payload: dict, private_key: str, kid: str) -> str:
        der = pkcs8_der(private_key)
        key = self._keys.get(der)
        if key is None:
            key = self._keys[der] = self._import_key(der)
        data = signing_input(payload, kid)
        return data.decode() + "." + _b64url(self._sign(key, data))
