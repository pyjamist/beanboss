"""Authentication endpoints (User Login epic, task E39.5).

Contract: ``docs/auth/DESIGN.md`` §4 (flows) and §5 (the open-endpoint list);
audit rows per ``docs/auth/AUDIT.md`` §4. These are the three OPEN endpoints
(login, forgot-password, reset-password) plus the two session endpoints
(logout, me) - everything else under ``/api/v1/`` starts requiring a session
with E39.6, which adds the auth dependency and the ACL matrix.

Deliberate properties (the design's, not mine):

- **No enumeration.** Login failures answer one generic 401
  ``authentication_required`` whether the login is unknown or the password is
  wrong; forgot-password always answers 200. The attempted login is recorded
  in the audit trail (operator-only data) instead of the response.
- **No secrets in the logs.** The only credential-shaped log line is the OTP
  delivery (decision D2: the service log IS the delivery channel for this
  local deployment, which is why codes are hashed at rest, short-lived and
  single-use). Passwords, hashes and session tokens are never logged.
- **One transaction per write.** A session and its ``account_login`` row
  commit together; a failed mutation leaves no audit row.

The throttle counters are in-memory (single-worker uvicorn - documented in
DESIGN.md §4); a restart clears them, which only ever loosens the limit.
"""
from __future__ import annotations

import logging
import sqlite3
import time
import uuid

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field

from backend import audit, config, database, events, observability, sessions
from backend.events import utcnow_z
from backend.observability import CodedHTTPException

router = APIRouter(prefix="/auth", tags=["auth"])

#: The generic failure the API gives for every credential problem - one
#: string, one code, no account-existence signal.
INVALID_CREDENTIALS = "Invalid login or password."
INVALID_OTP = "That reset code is not valid."


class LoginBody(BaseModel):
    login: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=1, max_length=200)


class ForgotPasswordBody(BaseModel):
    login: str = Field(min_length=1, max_length=120)


class ResetPasswordBody(BaseModel):
    login: str = Field(min_length=1, max_length=120)
    code: str = Field(min_length=1, max_length=12)
    # snake_case like every other endpoint's wire contract (AGENTS.md);
    # the auth payloads are new JSON on the same API, not a separate dialect.
    new_password: str = Field(min_length=1, max_length=200)


# ---------------------------------------------------------------------------
# Login throttling: N failures per window per (login, client IP)
# ---------------------------------------------------------------------------


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _recent_failures(conn, login: str, ip: str) -> list[float]:
    """The (login, ip) failures inside the window, oldest first.

    Stored in the database (migration 0015), not a module-level dict: an
    in-memory counter is reset by every restart, so a lockout could be cleared
    by restarting the service (security review P1). Persisting it also makes
    the counters shared across worker processes rather than per-process.
    """
    cutoff = time.time() - sessions.login_window_minutes() * 60
    rows = conn.execute(
        "SELECT at_epoch FROM login_failures "
        "WHERE login = ? AND ip = ? AND at_epoch >= ? ORDER BY at_epoch",
        (login, ip, cutoff),
    ).fetchall()
    return [float(row["at_epoch"]) for row in rows]


def _prune(conn, login: str, ip: str, now: float) -> list[float]:
    """Drop the (login, ip) rows that have aged out; return the survivors."""
    cutoff = now - sessions.login_window_minutes() * 60
    with conn:
        conn.execute(
            "DELETE FROM login_failures WHERE login = ? AND ip = ? AND at_epoch < ?",
            (login, ip, cutoff),
        )
    return _recent_failures(conn, login, ip)


def _throttled(conn, login: str, ip: str) -> bool:
    return len(_recent_failures(conn, login, ip)) >= sessions.login_max_failures()


def _record_failure(conn, login: str, ip: str) -> None:
    with conn:
        conn.execute(
            "INSERT INTO login_failures (login, ip, at_epoch) VALUES (?, ?, ?)",
            (login, ip, time.time()),
        )
    _prune(conn, login, ip, time.time())


def _clear_failures(conn, login: str, ip: str) -> None:
    with conn:
        conn.execute(
            "DELETE FROM login_failures WHERE login = ? AND ip = ?", (login, ip)
        )


def reset_throttle() -> None:
    """Test hook: forget the in-memory throttle state.

    The counters live in the database now, so this clears nothing durable -
    tests that need a clean throttle delete their `login_failures` rows. Kept
    (and side-effect free) because the per-test fixture calls it before the
    test database exists.
    """
    return



# A real argon2id hash of a throwaway value, verified against unknown logins
# so "no such login" and "wrong password" cost the same time (the response is
# identical either way; the timing side channel is closed too).
_dummy_hash: str | None = None


def _authenticate(conn: sqlite3.Connection, login_name: str, password: str) -> sqlite3.Row | None:
    """The account row on a verified credential, else None."""
    global _dummy_hash
    row = conn.execute(
        "SELECT id, password_hash FROM accounts WHERE login = ?", (login_name,)
    ).fetchone()
    if row is None:
        if _dummy_hash is None:
            _dummy_hash = sessions.hash_password("timing-equalization-placeholder")
        sessions.verify_password(_dummy_hash, password)
        return None
    if not sessions.verify_password(row["password_hash"], password):
        return None
    # Never hand the hash back to a caller that might serialize it.
    return sessions.get_account(conn, row["id"])


class BootstrapBody(BaseModel):
    login: str = Field(min_length=1, max_length=120)
    display_name: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=200)


def _account_count(conn) -> int:
    return int(conn.execute("SELECT COUNT(*) AS n FROM accounts").fetchone()["n"])


@router.get("/bootstrap")
def bootstrap_status() -> dict[str, bool]:
    """Whether a first-run account can still be created.

    The login screen asks this before offering "create your workspace": the
    endpoint is one-shot, so the UI must not present a form that would only
    ever answer 409. Public and session-free by necessity - there is no
    account to authenticate with yet.
    """
    conn = database.connect()
    try:
        return {"available": _account_count(conn) == 0}
    finally:
        conn.close()


@router.post("/bootstrap")
def bootstrap(body: BootstrapBody, response: Response) -> dict:
    """Create the first account, make it the workspace Manager, sign in.

    A fresh install carries an empty workspace (migration 0016 emptied the
    seeded demonstration content but keeps the tenancy root, which every
    tenant table's ``workspace_id NOT NULL`` requires). This is the only way
    to create an account: there is no signup for an existing workspace, and
    no other route can mint the first Manager.

    Refuses with 409 once any account exists, so it cannot be used to add a
    second owner or to enumerate. The new Member holds the workspace
    assignee responsibility (``workspaces.assignee_member_id``), which is
    what makes ``require_manager`` pass for everything downstream.
    """
    login_name = body.login.strip().lower()
    display_name = body.display_name.strip()
    if len(body.password) < sessions.password_min_length():
        raise CodedHTTPException(
            422, "password_too_short",
            f"Password must be at least {sessions.password_min_length()} characters.",
        )
    conn = database.connect()
    try:
        if _account_count(conn):
            raise CodedHTTPException(
                409, "bootstrap_unavailable",
                "This workspace already has an account. Sign in instead.",
            )
        workspace = conn.execute(
            "SELECT id FROM workspaces ORDER BY id LIMIT 1"
        ).fetchone()
        if workspace is None:
            # Cannot happen on a migrated database (the tenancy root is
            # structural), but fail loudly rather than inserting orphans.
            raise CodedHTTPException(409, "no_workspace", "No workspace exists to join.")

        account_id = f"account-{uuid.uuid4()}"
        member_id = f"member-{uuid.uuid4()}"
        now = utcnow_z()
        with conn:
            conn.execute(
                "INSERT INTO accounts (id, login, display_name, password_hash,"
                " created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (account_id, login_name, display_name,
                 sessions.hash_password(body.password), now, now),
            )
            conn.execute(
                "INSERT INTO members (id, name, workspace_id, role, account_id,"
                " created_at, updated_at) VALUES (?, ?, ?, 'manager', ?, ?, ?)",
                (member_id, display_name, workspace["id"], account_id, now, now),
            )
            # The root outlives its Members and is nullable, so this is what
            # hands the workspace to its first Manager.
            conn.execute(
                "UPDATE workspaces SET assignee_member_id = ?, updated_at = ?"
                " WHERE id = ?",
                (member_id, now, workspace["id"]),
            )
            events.make_event(
                conn, "member_created",
                f"Member \u201c{display_name}\u201d added",
                entity_type="member", entity_id=member_id, entity_label=display_name,
            )
            audit.insert_audit(
                conn, actor_id=account_id, action="account_bootstrap",
                workspace_id=workspace["id"], entity_type="member",
                entity_id=member_id, changes=None,
            )
            token, _expires_at = sessions.create_session(conn, account_id, workspace["id"])
            session_row = conn.execute(
                "SELECT * FROM sessions WHERE id = ?",
                (sessions.hash_session_token(token),),
            ).fetchone()
            payload = sessions.me_payload(conn, sessions.get_account(conn, account_id), session_row)
        sessions.set_session_cookie(response, token, sessions.session_ttl_hours() * 3600)
        return payload
    except sqlite3.IntegrityError:
        # login is UNIQUE: two browsers racing the first-run form.
        raise CodedHTTPException(
            409, "bootstrap_unavailable",
            "This workspace already has an account. Sign in instead.",
        ) from None
    finally:
        conn.close()


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response) -> dict:
    """Verify credentials, open a session, return the /auth/me payload."""
    login_name = body.login.strip().lower()
    ip = _client_ip(request)
    conn = database.connect()
    try:
        if _throttled(conn, login_name, ip):
            raise CodedHTTPException(
                429, "login_throttled",
                f"Too many failed sign-in attempts. Try again in "
                f"{sessions.login_window_minutes()} minutes.",
            )
        account = _authenticate(conn, login_name, body.password)
        if account is None:
            _record_failure(conn, login_name, ip)
            # Its own transaction: the trail records attempts that changed
            # nothing, so it must survive the 401.
            with conn:
                audit.insert_audit(
                    conn, actor_id=None, action="account_login_failed",
                    changes={"login": login_name, "reason": "bad_password"},
                )
            raise CodedHTTPException(401, "authentication_required", INVALID_CREDENTIALS)
        with conn:
            listed = sessions.memberships(conn, account["id"])
            active = sessions.active_workspace_id(listed, None)
            token, _expires_at = sessions.create_session(conn, account["id"], active)
            audit.insert_audit(
                conn, actor_id=account["id"], action="account_login", workspace_id=active,
            )
            session_row = conn.execute(
                "SELECT * FROM sessions WHERE id = ?", (sessions.hash_session_token(token),)
            ).fetchone()
            payload = sessions.me_payload(conn, account, session_row)
        _clear_failures(conn, login_name, ip)
        sessions.set_session_cookie(response, token, sessions.session_ttl_hours() * 3600)
        return payload
    finally:
        conn.close()


@router.post("/logout")
def logout(request: Request, response: Response) -> dict[str, str]:
    """Drop the session row and clear the cookie (idempotent: an absent or
    already-expired session still answers 200 with the cookie cleared)."""
    conn = database.connect()
    try:
        row = sessions.resolve_session(conn, request.cookies.get(sessions.cookie_name()))
        if row is not None:
            with conn:
                sessions.delete_session(conn, row["id"])
                audit.insert_audit(conn, actor_id=row["account_id"], action="account_logout")
        sessions.clear_session_cookie(response)
        return {"status": "ok"}
    finally:
        conn.close()


@router.get("/me")
def me(request: Request) -> dict:
    """The frontend bootstrap: account, memberships (role resolved per
    request - decision D1) and the active workspace."""
    conn = database.connect()
    try:
        row = sessions.resolve_session(conn, request.cookies.get(sessions.cookie_name()))
        account = sessions.get_account(conn, row["account_id"]) if row is not None else None
        if row is None or account is None:
            if row is not None:  # the account row vanished under a live session
                with conn:
                    sessions.delete_session(conn, row["id"])
            raise CodedHTTPException(401, "authentication_required", "Sign in to continue.")
        with conn:
            sessions.touch_session(conn, row)
        return sessions.me_payload(conn, account, row)
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Forgot / reset password - the OTP flow (DESIGN.md §4, decision D2)
# ---------------------------------------------------------------------------


def _issue_otp(conn: sqlite3.Connection, account_id: str) -> str:
    """Invalidate the account's outstanding codes and issue a fresh one.
    Returns the plaintext code - the caller logs it once and forgets it."""
    conn.execute(
        "UPDATE password_reset_otps SET consumed = 1"
        " WHERE account_id = ? AND consumed = 0",
        (account_id,),
    )
    code = sessions.new_otp_code()
    conn.execute(
        "INSERT INTO password_reset_otps (id, account_id, code_hash, expires_at,"
        " attempts, consumed, created_at) VALUES (?, ?, ?, ?, 0, 0, ?)",
        (
            f"otp-{uuid.uuid4()}",
            account_id,
            sessions.hash_otp(code),
            sessions.iso_now_plus(sessions.otp_ttl_minutes()),
            utcnow_z(),
        ),
    )
    return code


def _otp_failure_reason(
    conn: sqlite3.Connection, otp: sqlite3.Row | None, code: str
) -> str | None:
    """None when the code is usable; otherwise the audit reason. A wrong code
    consumes one attempt - the cap is what stops guessing."""
    if otp is None:
        return "no_code"
    if otp["consumed"]:
        return "already_used"
    if sessions.is_expired(otp["expires_at"]):
        return "expired"
    if otp["attempts"] >= sessions.otp_max_attempts():
        return "attempts_exhausted"
    if not sessions.verify_otp(otp["code_hash"], code):
        conn.execute(
            "UPDATE password_reset_otps SET attempts = attempts + 1 WHERE id = ?",
            (otp["id"],),
        )
        return "bad_code"
    return None


@router.post("/forgot-password")
def forgot_password(body: ForgotPasswordBody) -> dict[str, str]:
    """Always 200 - the response never says whether the login exists. When it
    does, a fresh code is issued and delivered as one structured log line
    (decision D2: this local deployment has no mail channel)."""
    login_name = body.login.strip().lower()
    conn = database.connect()
    try:
        account = conn.execute(
            "SELECT id FROM accounts WHERE login = ?", (login_name,)
        ).fetchone()
        code: str | None = None
        with conn:
            if account is not None:
                code = _issue_otp(conn, account["id"])
            # Recorded even for an unknown login (actor NULL): the operator
            # gets a trail of reset attempts. Never exposed through any API.
            audit.insert_audit(
                conn,
                actor_id=account["id"] if account is not None else None,
                action="password_reset_requested",
                changes={"login": login_name},
            )
        if code is not None:
            # Gated by auth.log_otp_codes (security review, P1): the code is a
            # credential, so it only reaches the log on a deployment that opts
            # in. With the flag off the reset still works - the code is simply
            # not recoverable from the log.
            if config.auth_log_otp_codes():
                observability.log_event(
                    logging.INFO, "password_reset_otp",
                    login=login_name, code=code,
                    expires_in_minutes=sessions.otp_ttl_minutes(),
                )
            else:
                observability.log_event(
                    logging.INFO, "password_reset_otp_suppressed",
                    login=login_name,
                    reason="auth.log_otp_codes is false",
                )
        return {"status": "ok"}
    finally:
        conn.close()


@router.post("/reset-password")
def reset_password(body: ResetPasswordBody, response: Response) -> dict[str, str]:
    """Verify the code, store the new hash, consume the code, and invalidate
    every session of the account - the reset takes effect everywhere at once."""
    login_name = body.login.strip().lower()
    minimum = sessions.password_min_length()
    if len(body.new_password) < minimum:
        raise CodedHTTPException(
            422, "invalid_payload",
            f"Password must be at least {minimum} characters.",
        )
    conn = database.connect()
    try:
        account = conn.execute(
            "SELECT id, password_hash FROM accounts WHERE login = ?", (login_name,)
        ).fetchone()
        if account is None:
            # Same answer as a bad code: no account-existence signal.
            raise CodedHTTPException(403, "permission_denied", INVALID_OTP)
        with conn:
            # The LIVE code is the newest row. ``created_at`` is second-precision
            # and ``id`` is a random uuid, so a code issued in the same second as
            # its predecessor ties on both - ``rowid`` (SQLite's monotonic
            # insertion counter) is the only deterministic tie-break. Filtering
            # on ``consumed = 0`` here would blur "already used" into "no code",
            # which the audit trail distinguishes.
            otp = conn.execute(
                "SELECT * FROM password_reset_otps WHERE account_id = ?"
                " ORDER BY rowid DESC",
                (account["id"],),
            ).fetchone()
            reason = _otp_failure_reason(conn, otp, body.code)
            if reason is not None:
                audit.insert_audit(
                    conn, actor_id=account["id"], action="password_reset_failed",
                    changes={"login": login_name, "reason": reason},
                )
        if reason is not None:
            raise CodedHTTPException(403, "permission_denied", INVALID_OTP)
        if sessions.verify_password(account["password_hash"], body.new_password):
            raise CodedHTTPException(
                422, "invalid_payload",
                "The new password must differ from the current one.",
            )
        with conn:
            conn.execute(
                "UPDATE accounts SET password_hash = ?, updated_at = ? WHERE id = ?",
                (sessions.hash_password(body.new_password), utcnow_z(), account["id"]),
            )
            conn.execute(
                "UPDATE password_reset_otps SET consumed = 1 WHERE id = ?", (otp["id"],)
            )
            sessions.invalidate_account_sessions(conn, account["id"])
            audit.insert_audit(
                conn, actor_id=account["id"], action="password_reset_completed",
            )
        # This browser's own cookie died with the reset.
        sessions.clear_session_cookie(response)
        return {"status": "ok"}
    finally:
        conn.close()