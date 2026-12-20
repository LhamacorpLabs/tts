"""Share links: PIN hashing and the short-lived access tokens a correct PIN earns.

A public link is just its random token. A PIN-protected one also needs an access token, which POST .../unlock hands
out after a correct PIN and which the audio URL then carries (an <audio src> or a download link cannot send headers)."""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time

PIN_MIN, PIN_MAX = 6, 10
MAX_FAILED_PINS = 5
LOCK_SECONDS = 15 * 60
ACCESS_SECONDS = 60 * 60
_ITERATIONS = 200_000


def valid_pin(pin: str) -> bool:
    return pin.isascii() and pin.isdigit() and PIN_MIN <= len(pin) <= PIN_MAX


def hash_pin(pin: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode(), salt, _ITERATIONS)
    return f"{salt.hex()}${digest.hex()}"


def check_pin(pin: str, stored: str) -> bool:
    salt, _, digest = stored.partition("$")
    candidate = hashlib.pbkdf2_hmac("sha256", pin.encode(), bytes.fromhex(salt), _ITERATIONS)
    return hmac.compare_digest(candidate.hex(), digest)


class AccessSigner:
    """Signs "this token was unlocked until T". The key lives in memory, so a restart makes people enter the PIN again."""

    def __init__(self, key: bytes | None = None, clock=time.time):
        self._key = key or secrets.token_bytes(32)
        self._clock = clock

    def _mac(self, token: str, expires: int) -> str:
        raw = hmac.new(self._key, f"{token}.{expires}".encode(), hashlib.sha256).digest()
        return base64.urlsafe_b64encode(raw).decode().rstrip("=")

    def issue(self, token: str) -> str:
        expires = int(self._clock()) + ACCESS_SECONDS
        return f"{expires}.{self._mac(token, expires)}"

    def valid(self, token: str, access: str | None) -> bool:
        if not access or "." not in access:
            return False
        stamp, _, mac = access.partition(".")
        if not stamp.isdigit() or int(stamp) < self._clock():
            return False
        return hmac.compare_digest(mac, self._mac(token, int(stamp)))
