"""Access control for the Weightroom API (dashboard and mobile app).

Auth is enabled when WEIGHTROOM_PASSWORD is set. Logging in with that password
issues a random API token. Only its SHA-256 is stored (`api_tokens`), so a copy of
the database cannot be replayed. The token is accepted either as
`Authorization: Bearer <token>` (mobile app) or as the `weightroom_token` HttpOnly
cookie (browser dashboard). Tokens are revoked individually or all at once.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import sqlite3
import time
from collections import deque
from datetime import UTC, datetime

COOKIE_NAME = "weightroom_token"
COOKIE_MAX_AGE = 60 * 60 * 24 * 365
TOKEN_PREFIX = "wr_"

# Paths reachable without a token.
PUBLIC_PATHS = frozenset({"/api/health", "/api/auth/status", "/api/auth/login"})

# Login throttling: at most MAX_FAILURES failed attempts per client in WINDOW_SEC.
MAX_FAILURES = 10
WINDOW_SEC = 15 * 60


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def check_password(expected: str, given: str) -> bool:
    return bool(expected) and hmac.compare_digest(expected.encode(), given.encode())


def issue_token(conn: sqlite3.Connection, name: str) -> tuple[int, str]:
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    with conn:
        cur = conn.execute(
            "INSERT INTO api_tokens (token_hash, name, created_at) VALUES (?, ?, ?)",
            (hash_token(token), name, _now()),
        )
    return cur.lastrowid, token


def lookup_token(conn: sqlite3.Connection, token: str) -> int | None:
    """Return the token id when valid (and touch last_used_at), else None."""
    if not token:
        return None
    row = conn.execute(
        "SELECT id, last_used_at FROM api_tokens WHERE token_hash = ?", (hash_token(token),)
    ).fetchone()
    if row is None:
        return None
    now = _now()
    # Avoid a write on every request: refresh at most once per minute.
    if row["last_used_at"] is None or row["last_used_at"][:16] != now[:16]:
        with conn:
            conn.execute("UPDATE api_tokens SET last_used_at = ? WHERE id = ?", (now, row["id"]))
    return row["id"]


def list_tokens(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        "SELECT id, name, created_at, last_used_at FROM api_tokens ORDER BY created_at DESC, id DESC"
    ).fetchall()
    return [dict(r) for r in rows]


def revoke_token(conn: sqlite3.Connection, token_id: int) -> bool:
    with conn:
        return conn.execute("DELETE FROM api_tokens WHERE id = ?", (token_id,)).rowcount > 0


def revoke_all(conn: sqlite3.Connection) -> int:
    with conn:
        return conn.execute("DELETE FROM api_tokens").rowcount


def extract_token(authorization: str | None, cookie: str | None) -> str:
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() == "bearer" and value.strip():
            return value.strip()
    return cookie or ""


class LoginThrottle:
    """In-memory sliding-window limiter for failed logins, keyed by client address."""

    def __init__(self, clock=time.monotonic) -> None:
        self._clock = clock
        self._failures: dict[str, deque[float]] = {}

    def _window(self, key: str) -> deque[float]:
        q = self._failures.setdefault(key, deque())
        cutoff = self._clock() - WINDOW_SEC
        while q and q[0] < cutoff:
            q.popleft()
        return q

    def blocked(self, key: str) -> bool:
        return len(self._window(key)) >= MAX_FAILURES

    def fail(self, key: str) -> None:
        self._window(key).append(self._clock())

    def reset(self, key: str) -> None:
        self._failures.pop(key, None)
