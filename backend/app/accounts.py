"""Local accounts for standalone mode: users and sessions in the SQLite database. LocalAuth has the same `current`
method as AuthClient, so the rest of the API cannot tell which one it has.

To reset a lost password from a shell in the container:  python -m app.accounts reset-password NAME
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import re
import secrets
import sqlite3
import sys
import threading
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from .auth import Unauthorized, User
from .db import new_id, now_iso

log = logging.getLogger("accounts")

ROLES = ("USER", "TESTER", "MODERATOR", "ADMIN")
MIN_PASSWORD, MAX_PASSWORD = 8, 128
MAX_FAILURES, LOCK_SECONDS = 5, 5 * 60
_USERNAME = re.compile(r"^[A-Za-z0-9_.-]{2,32}$")
_SCRYPT = {"n": 2 ** 14, "r": 8, "p": 1}

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'USER',
  display_name TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,
  avatar_updated_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,       -- only the hash: a copy of the database signs nobody in
  user_id TEXT NOT NULL,
  expires_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
"""


class AccountError(Exception):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    return f"{salt.hex()}${hashlib.scrypt(password.encode(), salt=salt, **_SCRYPT).hex()}"


def check_password(password: str, stored: str) -> bool:
    salt, _, digest = stored.partition("$")
    candidate = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), **_SCRYPT).hex()
    return hmac.compare_digest(candidate, digest)


def validate_password(password: str) -> str:
    if not MIN_PASSWORD <= len(password) <= MAX_PASSWORD:
        raise AccountError(f"The password must be {MIN_PASSWORD} to {MAX_PASSWORD} characters.")
    return password


def validate_role(role: str) -> str:
    if role not in ROLES:
        raise AccountError(f"The role must be one of {', '.join(ROLES)}.")
    return role


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Accounts:
    def __init__(self, path: Path, *, session_seconds: int = 7 * 24 * 3600, clock=time.time):
        self._path = Path(path)
        self._session_seconds = session_seconds
        self._clock = clock
        self._failures: dict[str, tuple[int, float]] = {}   # username -> failed sign-ins, locked until
        self._lock = threading.Lock()
        self._setup_code: str | None = None
        self._setup_lock = threading.Lock()
        # Checked when the name is unknown, so that answering takes as long as for a wrong password.
        self._dummy_hash = hash_password(secrets.token_hex(16))
        with closing(self._connect()) as conn, conn:
            conn.executescript(SCHEMA)

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._path, timeout=30)
        conn.row_factory = sqlite3.Row
        return conn

    def _all(self, sql: str, args: tuple = ()) -> list[dict]:
        with closing(self._connect()) as conn:
            return [dict(r) for r in conn.execute(sql, args).fetchall()]

    def _one(self, sql: str, args: tuple = ()) -> dict | None:
        rows = self._all(sql, args)
        return rows[0] if rows else None

    def _exec(self, sql: str, args: tuple = ()) -> None:
        with closing(self._connect()) as conn, conn:
            conn.execute(sql, args)

    # --- users ----------------------------------------------------------------------------------------------

    def get(self, user_id: str) -> dict | None:
        return self._one("SELECT * FROM users WHERE id=?", (user_id,))

    def by_name(self, username: str) -> dict | None:
        return self._one("SELECT * FROM users WHERE username=?", (username,))

    def list(self) -> list[dict]:
        return self._all("SELECT * FROM users ORDER BY username")

    def create(self, username: str, password: str, role: str = "USER", *, check_length: bool = True) -> dict:
        username = username.strip()
        if not _USERNAME.match(username):
            raise AccountError("The username must be 2 to 32 letters, digits, dots, dashes or underscores.")
        if check_length:
            validate_password(password)
        validate_role(role)
        user_id = new_id()
        try:
            self._exec("INSERT INTO users(id, username, password_hash, role, created_at) VALUES (?,?,?,?,?)",
                       (user_id, username, hash_password(password), role, now_iso()))
        except sqlite3.IntegrityError:
            raise AccountError("That username is taken.", 409)
        return self.get(user_id)  # type: ignore[return-value]

    def has_users(self) -> bool:
        return self._one("SELECT 1 FROM users LIMIT 1") is not None

    def bootstrap(self, username: str, password: str) -> None:
        """On a start with no users: create the admin from the settings, or, without a password there, log a code that
        lets whoever can read the logs create it in the app. Does nothing once any user exists."""
        if self.has_users():
            return
        if password:
            if len(password) < MIN_PASSWORD:
                log.warning("ADMIN_PASSWORD is shorter than %d characters; change it after signing in", MIN_PASSWORD)
            self.create(username or "admin", password, "ADMIN", check_length=False)
            log.info("created the first admin, %s", username or "admin")
            return
        # Kept in memory only, so a restart makes a new one.
        self._setup_code = "-".join(secrets.token_hex(2) for _ in range(4))
        log.warning("No users yet. Open TTS Studio and create the admin with this setup code: %s", self._setup_code)

    def needs_setup(self) -> bool:
        return self._setup_code is not None and not self.has_users()

    def set_up(self, code: str, username: str, password: str) -> dict:
        """Create the first admin from the app and sign them in. Works once."""
        with self._setup_lock:   # two requests at once must not make two admins
            if not self.needs_setup():
                raise AccountError("Setup is already done. Reload the page and sign in.", 409)
            typed = code.strip().lower().replace("-", "")
            if not hmac.compare_digest(typed.encode(), self._setup_code.replace("-", "").encode()):  # type: ignore[union-attr]
                raise AccountError("Wrong setup code. Copy it from the backend's logs.", 403)
            self.create(username, password, "ADMIN")
            self._setup_code = None
        return self.sign_in(username, password)

    def set_password(self, user_id: str, password: str, *, keep_token: str | None = None) -> None:
        """Changing a password signs the account out everywhere, except the session in `keep_token`."""
        self._exec("UPDATE users SET password_hash=? WHERE id=?", (hash_password(validate_password(password)), user_id))
        self._exec("DELETE FROM sessions WHERE user_id=? AND token_hash<>?",
                   (user_id, _token_hash(keep_token) if keep_token else ""))

    def set_role(self, user_id: str, role: str) -> None:
        self._exec("UPDATE users SET role=? WHERE id=?", (validate_role(role), user_id))

    def set_disabled(self, user_id: str, disabled: bool) -> None:
        self._exec("UPDATE users SET disabled=? WHERE id=?", (int(disabled), user_id))
        if disabled:
            self._exec("DELETE FROM sessions WHERE user_id=?", (user_id,))

    def set_display_name(self, user_id: str, display_name: str) -> None:
        name = display_name.strip()
        if len(name) > 50:
            raise AccountError("The display name must be 50 characters or fewer.")
        self._exec("UPDATE users SET display_name=? WHERE id=?", (name or None, user_id))

    def set_avatar_updated(self, user_id: str, present: bool) -> None:
        self._exec("UPDATE users SET avatar_updated_at=? WHERE id=?", (now_iso() if present else None, user_id))

    # --- sessions -------------------------------------------------------------------------------------------

    def sign_in(self, username: str, password: str) -> dict:
        key, now = username.strip().lower(), self._clock()
        with self._lock:
            count, locked_until = self._failures.get(key, (0, 0.0))
            if locked_until > now:
                raise AccountError("Too many failed attempts. Try again in a few minutes.", 429)
        user = self.by_name(username.strip())
        valid = len(password) <= MAX_PASSWORD and check_password(password, user["password_hash"] if user else self._dummy_hash)
        if not user or not valid or user["disabled"]:
            with self._lock:
                count = self._failures.get(key, (0, 0.0))[0] + 1
                if len(self._failures) > 1000:
                    self._failures.clear()
                self._failures[key] = (0, now + LOCK_SECONDS) if count >= MAX_FAILURES else (count, 0.0)
            raise AccountError("Wrong username or password.", 401)
        with self._lock:
            self._failures.pop(key, None)
        token, expires = secrets.token_urlsafe(32), now + self._session_seconds
        self._exec("DELETE FROM sessions WHERE expires_at<=?", (now,))
        self._exec("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?,?,?)",
                   (_token_hash(token), user["id"], expires))
        return {"token": token, "username": user["username"], "roles": [user["role"]],
                "expires": datetime.fromtimestamp(expires, timezone.utc).isoformat().replace("+00:00", "Z")}

    def sign_out(self, token: str) -> None:
        self._exec("DELETE FROM sessions WHERE token_hash=?", (_token_hash(token),))

    def user_for_token(self, token: str) -> dict | None:
        return self._one("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id "
                         "WHERE s.token_hash=? AND s.expires_at>? AND u.disabled=0", (_token_hash(token), self._clock()))


def bearer(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise Unauthorized("Missing bearer token")
    return authorization[7:]


class LocalAuth:
    def __init__(self, accounts: Accounts):
        self.accounts = accounts

    def current(self, authorization: str | None, *, fresh: bool = False) -> User:
        row = self.accounts.user_for_token(bearer(authorization))
        if row is None:
            raise Unauthorized("Invalid or expired token")
        # There are no email addresses here, so nothing waits for verification.
        return User(id=row["id"], username=row["username"], roles=(row["role"],), email_verified=True,
                    display_name=row["display_name"])


if __name__ == "__main__":
    import getpass
    import os

    if len(sys.argv) != 3 or sys.argv[1] != "reset-password":
        sys.exit("usage: python -m app.accounts reset-password NAME")
    accounts = Accounts(Path(os.environ.get("DATA_DIR", "/data")) / "tts.db")
    user = accounts.by_name(sys.argv[2])
    if user is None:
        sys.exit(f"No user called {sys.argv[2]}")
    try:
        accounts.set_password(user["id"], getpass.getpass("New password: "))
    except AccountError as exc:
        sys.exit(str(exc))
    accounts.set_disabled(user["id"], False)
    print("Password changed.")
