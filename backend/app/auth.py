"""Validates user tokens against the auth service, the same way SMQ does: GET {auth_api}/users/current."""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass

import httpx


class Unauthorized(Exception):
    pass


class AuthUnavailable(Exception):
    pass


ROLE_RANK = {"TESTER": 1, "MODERATOR": 2, "ADMIN": 3}


@dataclass(frozen=True)
class User:
    id: str
    username: str
    roles: tuple[str, ...]
    email_verified: bool = False
    display_name: str | None = None

    @property
    def label(self) -> str:
        """What other people see: the display name when the auth service has one, otherwise the username."""
        return self.display_name or self.username

    @property
    def is_admin(self) -> bool:
        return "ADMIN" in self.roles

    def max_text_chars(self, settings) -> int:
        """Text length limit: the longer one for the roles in settings.text_extended_roles, the base one for the rest."""
        if any(role in settings.text_extended_roles for role in self.roles):
            return max(settings.max_text_chars, settings.max_text_chars_extended)
        return settings.max_text_chars

    def has_at_least(self, allowed: tuple[str, ...]) -> bool:
        """True with one of these roles or a higher one: ADMIN > MODERATOR > TESTER. So whatever testers can see,
        moderators and admins can too. An empty list allows nobody."""
        if not allowed:
            return False
        lowest = min((ROLE_RANK[role] for role in allowed if role in ROLE_RANK), default=None)
        return any(role in allowed or (lowest is not None and ROLE_RANK.get(role, 0) > lowest) for role in self.roles)

    def can_converse(self, settings) -> bool:
        """Conversation mode is behind a toggle: settings.conversation_roles, and every role above those."""
        return self.has_at_least(settings.conversation_roles)

    @property
    def can_manage_workers(self) -> bool:
        """Admins and moderators run the GPU workers. Only admins see other people's jobs and voices."""
        return "ADMIN" in self.roles or "MODERATOR" in self.roles


class AuthClient:
    def __init__(self, auth_api: str, ttl_seconds: int = 60, *, http: httpx.Client | None = None, clock=time.monotonic):
        self._url = auth_api.rstrip("/") + "/users/current"
        self._ttl = ttl_seconds
        self._http = http or httpx.Client(timeout=10.0)
        self._clock = clock
        self._cache: dict[str, tuple[float, User]] = {}
        self._lock = threading.Lock()

    def current(self, authorization: str | None, *, fresh: bool = False) -> User:
        if not authorization or not authorization.lower().startswith("bearer "):
            raise Unauthorized("Missing bearer token")
        now = self._clock()
        with self._lock:
            hit = None if fresh else self._cache.get(authorization)
            if hit and hit[0] > now:
                return hit[1]
        try:
            response = self._http.get(self._url, headers={"Authorization": authorization})
        except httpx.HTTPError as exc:
            raise AuthUnavailable(f"Auth service unreachable: {exc}") from exc
        if response.status_code in (401, 403):
            raise Unauthorized("Invalid or expired token")
        if response.status_code != 200:
            raise AuthUnavailable(f"Auth service answered {response.status_code}")
        data = response.json()
        user = User(id=str(data["id"]), username=data["username"], roles=tuple(data.get("roles") or ()),
                    email_verified=data.get("emailVerified") is True,
                    display_name=(data.get("displayName") or "").strip() or None)
        with self._lock:
            if len(self._cache) > 1000:
                self._cache = {k: v for k, v in self._cache.items() if v[0] > now}
            self._cache[authorization] = (now + self._ttl, user)
        return user
