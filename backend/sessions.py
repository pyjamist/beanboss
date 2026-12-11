"""Cookie sessions and password hashing (User Login epic, task E39.5).

Design contract: ``docs/auth/DESIGN.md`` §4 (flows), §8-§9 (posture). This
module is the session store + password/OTP primitives only - the endpoint
flows live in ``backend/routers/auth.py``, and every audit row rides along
in the caller's transaction (``docs/auth/AUDIT.md``).

Properties the design depends on:

- A session token is 256 bits from :mod:`secrets`; only its SHA-256 is
  stored (as ``sessions.id``), so a database leak cannot be replayed as a
  login.
- The cookie is HttpOnly, SameSite=Lax, Path=/, no Domain, and not Secure -
  this is a LAN http deployment (DESIGN.md §9 documents the trade-off).
- Sliding expiry: an authenticated request refreshes ``expires_at``, at most
  one write per hour per session (an in-memory throttle) to avoid write
  amplification on every request.
- Role resolution is per request (session -> account -> active workspace ->
  ``Member.role``), so logout, role changes, and password resets take effect
  immediately - decision D1.

Timestamps are the service clock's ISO-8601 UTC ``Z`` strings (second
precision), like every other column in the database.
"""
from __future__ import annotations

import hashlib
import secrets
import sqlite3
import time
from datetime import datetime, timezone
from typing import Any

from argon2 import PasswordHasher
from argon2.exceptions import Argon2Error

from . import config
from .events import utcnow_z

#: argon2id with the library's default parameters (OWASP's first choice for
#: password storage). The parameters are embedded in the stored hash, so they
#: can be re-tuned later without invalidating existing hashes.
_ph = PasswordHasher()

#: Per-session sliding-refresh throttle: session id -> last refresh epoch.
#: In-memory by nature (a restart only costs one extra refresh write).
_touches: dict[str, float] = {}

#: Refresh at most once per hour per session (DESIGN.md §4).
_TOUCH_INTERVAL_SECONDS = 3600


class AuthConfigError(Exception):
    """The ``auth`` section of the configuration is unusable."""


def _positive(value: int, name: str) -> int:
    if value <= 0:
        raise AuthConfigError(f"auth.{name} must be positive")
    return value


def session_ttl_hours() -> int:
    return _positive(config.auth_session_ttl_hours(), "session_ttl_hours")


def cookie_name() -> str:
    name = config.auth_cookie_name()
    if not name:
        raise AuthConfigError("auth.cookie_name must be a non-empty string")
    return name


def otp_ttl_minutes() -> int:
    return _positive(config.auth_otp_ttl_minutes(), "otp_ttl_minutes")


def otp_max_attempts() -> int:
    return _positive(config.auth_otp_max_attempts(), "otp_max_attempts")


def password_min_length() -> int:
    return _positive(config.auth_password_min_length(), "password_min_length")


def login_max_failures() -> int:
    return _positive(config.auth_login_max_failures(), "login_max_failures")


def login_window_minutes() -> int:
    return _positive(config.auth_login_window_minutes(), "login_window_minutes")


# ---------------------------------------------------------------------------
# Passwords and OTP codes
# ---------------------------------------------------------------------------


def hash_password(password: str) -> str:
    """Hash a password for storage (argon2id; parameters embedded)."""
    return _ph.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    """Verify a password against a stored hash. Never raises - every failure
    mode (mismatch, malformed hash, unusable parameters) is a False."""
    try:
        _ph.verify(password_hash, password)
        return True
    except Argon2Error:
        return False
    except (TypeError, ValueError):
        return False


def new_otp_code() -> str:
    """A 6-digit numeric reset code (DESIGN.md §4)."""
    return f"{secrets.randbelow(1_000_000):06d}"


def hash_otp(code: str) -> str:
    """OTPs are stored hashed (DESIGN.md §4): short-lived, attempt-capped and
    single-use - that is the mitigation the design relies on instead of a slow
    KDF for a low-entropy value."""
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def verify_otp(code_hash: str, code: str) -> bool:
    return secrets.compare_digest(code_hash, hash_otp(code))


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------


def new_session_token() -> str:
    """A fresh 256-bit session token - the cookie value; never stored raw."""
    return secrets.token_urlsafe(32)


def hash_session_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _iso(epoch_seconds: float) -> str:
    return datetime.fromtimestamp(epoch_seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _epoch(iso: str) -> float:
    return datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()


def is_expired(iso: str) -> bool:
    """Whether a service-clock stamp (session/OTP expiry) has passed."""
    return _epoch(iso) <= time.time()


def iso_now_plus(minutes: int) -> str:
    """An expiry stamp ``minutes`` from now, in the service clock's format."""
    return _iso(time.time() + minutes * 60)


def create_session(
    conn: sqlite3.Connection,
    account_id: str,
    active_workspace_id: str | None = None,
) -> tuple[str, str]:
    """Insert a session row; returns ``(raw token, expires_at)``.

    The caller owns the transaction: wrap this together with the audit row so
    a session and its ``account_login`` entry commit or fail as one.
    """
    now = time.time()
    token = new_session_token()
    session_id = hash_session_token(token)
    expires_at = _iso(now + session_ttl_hours() * 3600)
    conn.execute(
        "INSERT INTO sessions (id, account_id, active_workspace_id, created_at, expires_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (session_id, account_id, active_workspace_id, utcnow_z(), expires_at),
    )
    _touches.pop(session_id, None)
    return token, expires_at


def resolve_session(conn: sqlite3.Connection, token: str | None) -> sqlite3.Row | None:
    """The live session for a cookie token, or None (absent, unknown, or
    expired - an expired row is deleted on sight so they self-heal).

    The prune commits on its own: it is not part of any caller's mutation
    transaction (both callers resolve before opening one).
    """
    if not token:
        return None
    row = conn.execute(
        "SELECT * FROM sessions WHERE id = ?", (hash_session_token(token),)
    ).fetchone()
    if row is None:
        return None
    if is_expired(row["expires_at"]):
        delete_session(conn, row["id"])
        conn.commit()
        return None
    return row


def touch_session(conn: sqlite3.Connection, session_row: sqlite3.Row) -> None:
    """Slide the expiry forward - at most one write per hour per session.

    Self-committing like the expired-row prune: the sliding refresh is not
    part of any caller's mutation transaction (the dependency calls it on
    every authenticated request).
    """
    session_id = session_row["id"]
    now = time.time()
    last = _touches.get(session_id)
    if last is not None and now - last < _TOUCH_INTERVAL_SECONDS:
        return
    _touches[session_id] = now
    conn.execute(
        "UPDATE sessions SET expires_at = ? WHERE id = ?",
        (_iso(now + session_ttl_hours() * 3600), session_id),
    )
    conn.commit()


def delete_session(conn: sqlite3.Connection, session_id: str) -> None:
    conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
    _touches.pop(session_id, None)


def invalidate_account_sessions(conn: sqlite3.Connection, account_id: str) -> int:
    """Drop every session of an account (all workspaces): a password reset
    takes effect everywhere immediately (DESIGN.md §4)."""
    ids = [
        row["id"]
        for row in conn.execute(
            "SELECT id FROM sessions WHERE account_id = ?", (account_id,)
        ).fetchall()
    ]
    conn.execute("DELETE FROM sessions WHERE account_id = ?", (account_id,))
    for session_id in ids:
        _touches.pop(session_id, None)
    return len(ids)


def reset_touch_cache() -> None:
    """Test hook: forget the in-memory sliding-refresh throttle."""
    _touches.clear()


def set_session_cookie(response: Any, token: str, max_age_seconds: float) -> None:
    response.set_cookie(
        cookie_name(),
        token,
        max_age=int(max_age_seconds),
        path="/",
        httponly=True,
        samesite="lax",
        # Secure only when the deployment says so: over plain http a Secure
        # cookie is never returned by the browser, which would break sign-in.
        secure=config.cookie_secure(),
    )


def clear_session_cookie(response: Any) -> None:
    response.delete_cookie(cookie_name(), path="/")


# ---------------------------------------------------------------------------
# The /auth/me payload (DESIGN.md §4) - snake_case like the rest of the wire
# contract (AGENTS.md): the browser maps it to its domain model exactly the
# way it maps every workspace collection.
# ---------------------------------------------------------------------------


def memberships(conn: sqlite3.Connection, account_id: str) -> list[dict[str, Any]]:
    """Every workspace this account is a Member of, with its role and whether
    the Member holds the workspace assignee responsibility."""
    rows = conn.execute(
        "SELECT m.id AS member_id, m.role AS role, w.id AS workspace_id,"
        " w.name AS workspace_name, w.assignee_member_id AS assignee_member_id"
        " FROM members m JOIN workspaces w ON w.id = m.workspace_id"
        " WHERE m.account_id = ? ORDER BY w.name, w.id",
        (account_id,),
    ).fetchall()
    return [
        {
            "workspace_id": row["workspace_id"],
            "workspace_name": row["workspace_name"],
            "role": row["role"],
            "is_assignee": row["assignee_member_id"] == row["member_id"],
            "member_id": row["member_id"],
        }
        for row in rows
    ]


def active_workspace_id(
    listed: list[dict[str, Any]], session_value: str | None
) -> str | None:
    """The session's active workspace, falling back to the first membership -
    the auto-selection rule (a single workspace is always active)."""
    if session_value:
        return session_value
    return listed[0]["workspace_id"] if listed else None


def get_account(conn: sqlite3.Connection, account_id: str) -> sqlite3.Row | None:
    """The account row for a session - selected WITHOUT its password hash."""
    return conn.execute(
        "SELECT id, login, display_name, email, created_at, updated_at"
        " FROM accounts WHERE id = ?",
        (account_id,),
    ).fetchone()


def me_payload(
    conn: sqlite3.Connection,
    account: sqlite3.Row,
    session_row: sqlite3.Row | None,
) -> dict[str, Any]:
    """``{account, memberships, active_workspace_id}`` - the frontend bootstrap.
    Role is resolved per call from the members table (decision D1)."""
    listed = memberships(conn, account["id"])
    return {
        "account": {
            "id": account["id"],
            "login": account["login"],
            "display_name": account["display_name"],
            "email": account["email"],
        },
        "memberships": listed,
        "active_workspace_id": active_workspace_id(
            listed, session_row["active_workspace_id"] if session_row is not None else None
        ),
    }