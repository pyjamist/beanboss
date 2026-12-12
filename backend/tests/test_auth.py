"""Authentication tests (User Login epic, task E39.5).

Contract: ``docs/auth/DESIGN.md`` §4 (flows) and ``docs/auth/AUDIT.md`` §4
(the auth events). Run: ``uv run pytest backend/tests/test_auth.py -q``.

Most tests run against the REAL migration seed (the four accounts + members
migration 0013 creates) rather than the wiped ``client`` fixture, because the
seed is what the acceptance criterion "the seeded accounts sign in" is about.

There is no seeded password any more: migration 0016 emptied the initial
workspace, and the first-run bootstrap (``POST /api/v1/auth/bootstrap``) lets
each install choose its own owner password. The bootstrap test asserts that
hash is argon2id and not derivable from the login, without any plaintext.
"""
from __future__ import annotations

import io
import json
import logging

import pytest
from backend import audit, database, observability, sessions
from backend.api import app
from backend.events import utcnow_z
from backend.routers import auth as auth_router
from fastapi.testclient import TestClient

COOKIE = "beanboss_session"

def _lines(stream_text: str) -> list[dict]:
    out = []
    for line in stream_text.splitlines():
        line = line.strip()
        if line:
            out.append(json.loads(line))
    return out


def _audit_rows(conn, action: str | None = None) -> list:
    """Audit rows in INSERTION order.

    ``timestamp`` is second-precision (the service clock), so rows written in
    the same second tie - ``rowid`` is SQLite's monotonic insertion counter
    for a table with a TEXT primary key, and it is what makes the trail (and
    AUDIT.md's replay queries) deterministic.
    """
    sql = "SELECT * FROM audit_events"
    params: tuple = ()
    if action is not None:
        sql += " WHERE action = ?"
        params = (action,)
    return conn.execute(sql + " ORDER BY timestamp, rowid", params).fetchall()


@pytest.fixture()
def seeded_client(tmp_path, monkeypatch):
    """A TestClient against a fully migrated, UN-wiped database - the real
    0012/0013 seed (workspace, four accounts, four members, the assignee)."""
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "seeded.db"))
    database.run_migrations()
    with TestClient(app) as client:
        yield client


@pytest.fixture()
def log_capture():
    """Capture the service logger's JSON lines (the OTP delivery channel)."""
    stream = io.StringIO()
    logger = logging.getLogger(observability.LOGGER_NAME)
    previous = list(logger.handlers)
    logger.handlers = [observability.JsonLogHandler(stream)]
    yield stream
    logger.handlers = previous


def _otp_codes(stream_text: str, login: str) -> list[str]:
    return [
        line["code"]
        for line in _lines(stream_text)
        if line.get("event") == "password_reset_otp" and line.get("login") == login
    ]


def test_otp_logging_is_gated_by_config(seeded_client, log_capture, monkeypatch):
    """Security review P1: the reset code is a credential, so it only reaches
    the log when auth.log_otp_codes is on. With the gate off the request still
    succeeds (no enumeration) and the reset still works - the code is simply
    unrecoverable from the log."""
    from backend import config

    _seed_reset_account(seeded_client)
    monkeypatch.setattr(config, "auth_log_otp_codes", lambda: False)

    req = seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    assert req.status_code == 200

    logged = _lines(log_capture.getvalue())
    # The code never appears - not on the suppressed event, not anywhere.
    assert [ln for ln in logged if ln.get("event") == "password_reset_otp"] == []
    assert not any("code" in ln for ln in logged)
    # The suppression is itself auditable, so an operator can see a reset
    # happened without seeing the credential.
    assert any(ln.get("event") == "password_reset_otp_suppressed" for ln in logged)
    # And the code was still issued: it is stored hashed, ready to be redeemed.
    conn = database.connect()
    try:
        row = conn.execute("SELECT code_hash FROM password_reset_otps").fetchone()
    finally:
        conn.close()
    assert row is not None and row["code_hash"]


def _make_account(
    conn,
    *,
    login: str,
    password: str,
    account_id: str,
    member_id: str,
    name: str | None = None,
    role: str = "manager",
    email: str | None = None,
    workspace_id: str = "workspace-beanboss",
) -> None:
    """Insert an account + its Member link directly (tests own their fixture
    data; the seeded accounts cover the migration's own seed)."""
    now = utcnow_z()
    conn.execute(
        "INSERT INTO accounts (id, login, display_name, password_hash, email,"
        " created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (account_id, login, name or login, sessions.hash_password(password), email, now, now),
    )
    conn.execute(
        "INSERT INTO members (id, name, workspace_id, role, account_id, created_at,"
        " updated_at, capacity_hours_per_day) VALUES (?, ?, ?, ?, ?, ?, ?, 8)",
        (member_id, name or login, workspace_id, role, account_id, now, now),
    )


def _login(client: TestClient, login_name: str, password: str):
    return client.post("/api/v1/auth/login", json={"login": login_name, "password": password})


# --- the login / me / logout cycle -------------------------------------------

def test_login_sets_cookie_and_me_round_trips(seeded_client):
    conn = database.connect()
    try:
        with conn:
            _make_account(conn, login="dev.one", password="test-password-1",
                          account_id="account-dev-one", member_id="member-dev-one",
                          name="Dev One", email="dev.one@example.com")
    finally:
        conn.close()

    resp = _login(seeded_client, "dev.one", "test-password-1")
    assert resp.status_code == 200
    body = resp.json()
    # The login response IS the /auth/me payload (DESIGN.md §4).
    assert body["account"] == {
        "id": "account-dev-one",
        "login": "dev.one",
        "display_name": "Dev One",
        "email": "dev.one@example.com",
    }
    assert body["active_workspace_id"] == "workspace-beanboss"
    assert body["memberships"] == [
        {
            "workspace_id": "workspace-beanboss",
            "workspace_name": "BeanBoss",
            "role": "manager",
            "is_assignee": False,
            "member_id": "member-dev-one",
        }
    ]
    # No credential-shaped field ever rides the response.
    dumped = json.dumps(body)
    assert "password" not in dumped and "hash" not in dumped

    # The cookie is HttpOnly + SameSite=Lax + Path=/ (DESIGN.md §9).
    header = resp.headers["set-cookie"]
    assert header.startswith(f"{COOKIE}=")
    assert "HttpOnly" in header and "SameSite=lax" in header and "Path=/" in header

    me = seeded_client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["account"]["id"] == "account-dev-one"

    out = seeded_client.post("/api/v1/auth/logout")
    assert out.status_code == 200
    assert seeded_client.get("/api/v1/auth/me").status_code == 401

    # The cycle is audited (AUDIT.md §4).
    conn = database.connect()
    try:
        assert len(_audit_rows(conn, "account_login")) == 1
        assert len(_audit_rows(conn, "account_logout")) == 1
        row = _audit_rows(conn, "account_login")[0]
        assert row["actor_id"] == "account-dev-one"
        assert row["workspace_id"] == "workspace-beanboss"
    finally:
        conn.close()


def test_login_normalizes_the_login_field(seeded_client):
    """Trim + lowercase (DESIGN.md §4): the same account answers both forms."""
    conn = database.connect()
    try:
        with conn:
            _make_account(conn, login="dev.two", password="test-password-1",
                          account_id="account-dev-two", member_id="member-dev-two")
    finally:
        conn.close()
    assert _login(seeded_client, "  DEV.TWO  ", "test-password-1").status_code == 200


def test_me_without_a_session_is_401(seeded_client):
    resp = seeded_client.get("/api/v1/auth/me")
    assert resp.status_code == 401
    assert resp.json()["code"] == "authentication_required"


def test_session_row_stores_only_the_token_hash(seeded_client):
    """A database leak must not yield a usable session (DESIGN.md §4)."""
    conn = database.connect()
    try:
        with conn:
            _make_account(conn, login="dev.three", password="test-password-1",
                          account_id="account-dev-three", member_id="member-dev-three")
    finally:
        conn.close()
    _login(seeded_client, "dev.three", "test-password-1")
    conn = database.connect()
    try:
        row = conn.execute("SELECT * FROM sessions").fetchone()
        assert row is not None
        assert len(row["id"]) == 64  # a SHA-256 hex digest, not the cookie value
        cookie = seeded_client.cookies.get(COOKIE)
        assert cookie is not None
        assert sessions.hash_session_token(cookie) == row["id"]
        assert cookie != row["id"]
        # The raw token appears nowhere in the database.
        for table in ("sessions", "audit_events", "password_reset_otps"):
            blob = conn.execute(f"SELECT * FROM {table}").fetchall()
            assert all(cookie not in json.dumps(dict(r), default=str) for r in blob)
    finally:
        conn.close()


def test_session_cookie_secure_flag_follows_the_deployment_profile(seeded_client, monkeypatch):
    """Security review P1: the Secure flag is a deployment decision, not a
    constant, and both profiles must be asserted because the failure mode is
    silent either way.

    Over plain http a Secure cookie is never returned by the browser, so turning
    it on for the default localhost deployment would break sign-in outright.
    Over HTTPS it must be on, or the session can ride a downgraded request.
    """
    from backend import config  # local import, as the OTP-gate test above does

    conn = database.connect()
    try:
        with conn:
            _make_account(conn, login="dev.cookiesecure", password="test-password-1",
                          account_id="account-dev-cs", member_id="member-dev-cs")
    finally:
        conn.close()

    # Profile 1 - the default: plain http on localhost, no Secure flag.
    assert config.cookie_secure() is False
    plain = _login(seeded_client, "dev.cookiesecure", "test-password-1")
    assert plain.status_code == 200
    header = plain.headers["set-cookie"]
    assert header.startswith(f"{COOKIE}=")
    assert "HttpOnly" in header and "SameSite=lax" in header and "Path=/" in header
    # Case-insensitive: the attribute's casing is Starlette's, not a contract.
    assert "secure" not in header.lower(), header

    # Profile 2 - HTTPS: the same login carries the flag.
    monkeypatch.setattr(config, "cookie_secure", lambda: True)
    https_client = TestClient(app)
    secure = _login(https_client, "dev.cookiesecure", "test-password-1")
    assert secure.status_code == 200
    assert "secure" in secure.headers["set-cookie"].lower(), secure.headers["set-cookie"]


def test_expired_session_is_rejected_and_pruned(seeded_client):
    conn = database.connect()
    try:
        with conn:
            _make_account(conn, login="dev.four", password="test-password-1",
                          account_id="account-dev-four", member_id="member-dev-four")
    finally:
        conn.close()
    _login(seeded_client, "dev.four", "test-password-1")
    cookie = seeded_client.cookies.get(COOKIE)
    conn = database.connect()
    try:
        with conn:
            conn.execute(
                "UPDATE sessions SET expires_at = ? WHERE account_id = ?",
                (sessions.iso_now_plus(-1), "account-dev-four"),
            )
    finally:
        conn.close()
    client = TestClient(app)
    client.cookies.set(COOKIE, cookie or "")
    resp = client.get("/api/v1/auth/me")
    assert resp.status_code == 401
    conn = database.connect()
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM sessions").fetchone()["n"] == 0
    finally:
        conn.close()


# --- no enumeration, and the throttle -----------------------------------------

def test_unknown_login_and_wrong_password_answer_identically(seeded_client, log_capture):
    """One generic 401 for every credential problem (DESIGN.md §4) - the
    response carries no account-existence signal; the trail keeps the detail."""
    conn = database.connect()
    try:
        with conn:
            _make_account(conn, login="dev.five", password="test-password-1",
                          account_id="account-dev-five", member_id="member-dev-five")
    finally:
        conn.close()

    unknown = _login(seeded_client, "nobody.here", "whatever-1")
    wrong = _login(seeded_client, "dev.five", "not-the-password")
    assert unknown.status_code == wrong.status_code == 401
    assert unknown.json() == wrong.json()
    assert unknown.json()["code"] == "authentication_required"
    assert unknown.json()["detail"] == "Invalid login or password."
    # The request log carries method/path/status/duration/code only - never a
    # body, so no password can ride a log line.
    for line in _lines(log_capture.getvalue()):
        if line.get("event") == "request":
            assert set(line) <= {"ts", "level", "event", "method", "path", "status", "duration_ms", "code"}

    conn = database.connect()
    try:
        failed = _audit_rows(conn, "account_login_failed")
        assert len(failed) == 2
        assert all(row["actor_id"] is None for row in failed)  # no actor to attribute
        assert json.loads(failed[0]["changes"])["reason"] == "bad_password"
        assert {json.loads(row["changes"])["login"] for row in failed} == {
            "nobody.here", "dev.five",
        }
        assert conn.execute(
            "SELECT COUNT(*) AS n FROM audit_events WHERE changes LIKE '%test-password%'"
        ).fetchone()["n"] == 0  # never the password
    finally:
        conn.close()


def test_throttle_locks_out_after_the_configured_failures(seeded_client):
    """5 failures per 15 minutes per (login, IP) -> 429 (DESIGN.md §4)."""
    limit = sessions.login_max_failures()
    assert limit == 5  # the configured policy the acceptance criterion names
    for _ in range(limit):
        assert _login(seeded_client, "dev.six", "wrong").status_code == 401
    locked = _login(seeded_client, "dev.six", "wrong")
    assert locked.status_code == 429
    assert locked.json()["code"] == "login_throttled"
    # A different login from the same IP is unaffected (the key is the pair).
    assert _login(seeded_client, "dev.seven", "wrong").status_code == 401
    # And a correct password does not bypass the lock.
    conn = database.connect()
    try:
        with conn:
            _make_account(conn, login="dev.six", password="test-password-1",
                          account_id="account-dev-six", member_id="member-dev-six")
    finally:
        conn.close()
    assert _login(seeded_client, "dev.six", "test-password-1").status_code == 429


def test_throttle_survives_a_restart(seeded_client):
    """Security review P1: the counters live in the database (migration 0015),
    so restarting the service cannot clear a lockout. The old in-memory dict
    was module state, so a restart - or a second worker process - reset it."""
    limit = sessions.login_max_failures()
    for _ in range(limit):
        assert _login(seeded_client, "dev.six", "wrong").status_code == 401
    # The failures are durably recorded, not held in process memory.
    conn = database.connect()
    try:
        rows = conn.execute(
            "SELECT COUNT(*) AS n FROM login_failures WHERE login = 'dev.six'"
        ).fetchone()
    finally:
        conn.close()
    assert rows["n"] == limit

    # The lockout outlives process state: the counters are rows, not module
    # memory, so a restarted service (or a second worker) still enforces it.
    restarted = TestClient(app)
    with restarted:
        assert _login(restarted, "dev.six", "wrong").status_code == 429


def test_successful_login_clears_the_failure_count(seeded_client):
    conn = database.connect()
    try:
        with conn:
            _make_account(conn, login="dev.eight", password="test-password-1",
                          account_id="account-dev-eight", member_id="member-dev-eight")
    finally:
        conn.close()
    limit = sessions.login_max_failures()
    for _ in range(limit - 1):
        _login(seeded_client, "dev.eight", "wrong")
    assert _login(seeded_client, "dev.eight", "test-password-1").status_code == 200
    # The counter was cleared: one more mistake is not a lockout.
    assert _login(seeded_client, "dev.eight", "wrong").status_code == 401


# --- forgot / reset password (the OTP flow) ------------------------------------

def _seed_reset_account(seeded_client, login="dev.nine", password="test-password-1"):
    conn = database.connect()
    try:
        with conn:
            _make_account(conn, login=login, password=password,
                          account_id=f"account-{login.replace('.', '-')}",
                          member_id=f"member-{login.replace('.', '-')}")
    finally:
        conn.close()


def test_forgot_then_reset_with_the_code_read_from_the_log(seeded_client, log_capture):
    """The full flow (the acceptance criterion): request -> the code from the
    structured log line -> reset -> sign in with the NEW password."""
    _seed_reset_account(seeded_client)
    req = seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    assert req.status_code == 200  # always 200, no enumeration

    codes = _otp_codes(log_capture.getvalue(), "dev.nine")
    assert len(codes) == 1
    code = codes[0]
    assert len(code) == 6 and code.isdigit()
    # The delivery line carries exactly the documented fields (decision D2).
    delivered = [
        line for line in _lines(log_capture.getvalue())
        if line.get("event") == "password_reset_otp"
    ][0]
    assert delivered["expires_in_minutes"] == sessions.otp_ttl_minutes() == 10
    # The code is stored hashed, never in the clear.
    conn = database.connect()
    try:
        row = conn.execute("SELECT * FROM password_reset_otps").fetchone()
        assert row["code_hash"] == sessions.hash_otp(code)
        assert code not in row["code_hash"]
        assert conn.execute(
            "SELECT COUNT(*) AS n FROM password_reset_otps WHERE code_hash = ?", (code,)
        ).fetchone()["n"] == 0
    finally:
        conn.close()

    ok = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": code, "new_password": "a-brand-new-password"},
    )
    assert ok.status_code == 200
    assert _login(seeded_client, "dev.nine", "a-brand-new-password").status_code == 200
    assert _login(seeded_client, "dev.nine", "test-password-1").status_code == 401

    conn = database.connect()
    try:
        assert conn.execute(
            "SELECT consumed FROM password_reset_otps"
        ).fetchone()["consumed"] == 1  # single use
        # The migration's own seed rows are history, not this flow's output.
        actions = [
            row["action"] for row in _audit_rows(conn)
            if row["action"].startswith("password_reset")
        ]
        assert actions == ["password_reset_requested", "password_reset_completed"]
    finally:
        conn.close()


def test_reset_invalidates_every_session_of_the_account(seeded_client, log_capture):
    """A live session dies with the reset - everywhere, immediately (D1)."""
    _seed_reset_account(seeded_client)
    # Two browsers sign in with the same account.
    _login(seeded_client, "dev.nine", "test-password-1")
    first_cookie = seeded_client.cookies.get(COOKIE)
    other = TestClient(app)
    other.post("/api/v1/auth/login", json={"login": "dev.nine", "password": "test-password-1"})
    second_cookie = other.cookies.get(COOKIE)
    assert first_cookie and second_cookie and first_cookie != second_cookie

    # A reset lands; the code comes from the log exactly as in production.
    seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    code = _otp_codes(log_capture.getvalue(), "dev.nine")[-1]
    reset = other.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": code, "new_password": "a-brand-new-password"},
    )
    assert reset.status_code == 200

    # Both pre-reset cookies are dead, on any client that holds them.
    for cookie in (first_cookie, second_cookie):
        stale = TestClient(app)
        stale.cookies.set(COOKIE, cookie or "")
        assert stale.get("/api/v1/auth/me").status_code == 401
    conn = database.connect()
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM sessions").fetchone()["n"] == 0
    finally:
        conn.close()
    # And the new password works.
    fresh = TestClient(app)
    assert fresh.post(
        "/api/v1/auth/login",
        json={"login": "dev.nine", "password": "a-brand-new-password"},
    ).status_code == 200


def test_reset_enforces_the_password_policy(seeded_client, log_capture):
    """>= password_min_length characters, and different from the current one."""
    _seed_reset_account(seeded_client)
    seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    code = _otp_codes(log_capture.getvalue(), "dev.nine")[-1]

    short = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": code,
              "new_password": "x" * (sessions.password_min_length() - 1)},
    )
    assert short.status_code == 422
    assert short.json()["code"] == "invalid_payload"
    assert str(sessions.password_min_length()) in short.json()["detail"]
    # The rejected attempt did not consume the code: the flow is still usable.
    again = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": code, "new_password": "a-brand-new-password"},
    )
    assert again.status_code == 200

    # Resetting to the password you already have is refused.
    seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    code2 = _otp_codes(log_capture.getvalue(), "dev.nine")[-1]
    same = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": code2, "new_password": "a-brand-new-password"},
    )
    assert same.status_code == 422
    assert "differ from the current one" in same.json()["detail"]


def test_otp_is_single_use(seeded_client, log_capture):
    _seed_reset_account(seeded_client)
    seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    code = _otp_codes(log_capture.getvalue(), "dev.nine")[-1]
    first = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": code, "new_password": "a-brand-new-password"},
    )
    assert first.status_code == 200
    replay = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": code, "new_password": "another-password-1"},
    )
    assert replay.status_code == 403
    assert replay.json()["code"] == "permission_denied"
    assert replay.json()["detail"] == "That reset code is not valid."
    conn = database.connect()
    try:
        failed = _audit_rows(conn, "password_reset_failed")
        assert json.loads(failed[-1]["changes"])["reason"] == "already_used"
    finally:
        conn.close()


def test_otp_attempt_cap(seeded_client, log_capture):
    """Max 5 wrong attempts per code (DESIGN.md §4); then the correct code is
    dead too - guessing cannot outlast the cap."""
    _seed_reset_account(seeded_client)
    seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    code = _otp_codes(log_capture.getvalue(), "dev.nine")[-1]
    wrong = "000000" if code != "000000" else "111111"

    reasons = []
    for _ in range(sessions.otp_max_attempts()):
        resp = seeded_client.post(
            "/api/v1/auth/reset-password",
            json={"login": "dev.nine", "code": wrong, "new_password": "a-brand-new-password"},
        )
        assert resp.status_code == 403
        conn = database.connect()
        try:
            reasons.append(
                json.loads(_audit_rows(conn, "password_reset_failed")[-1]["changes"])["reason"]
            )
        finally:
            conn.close()
    assert set(reasons) == {"bad_code"}

    conn = database.connect()
    try:
        assert conn.execute(
            "SELECT attempts FROM password_reset_otps WHERE consumed = 0"
        ).fetchone()["attempts"] == sessions.otp_max_attempts()
    finally:
        conn.close()
    exhausted = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": code, "new_password": "a-brand-new-password"},
    )
    assert exhausted.status_code == 403
    conn = database.connect()
    try:
        assert json.loads(
            _audit_rows(conn, "password_reset_failed")[-1]["changes"]
        )["reason"] == "attempts_exhausted"
    finally:
        conn.close()


def test_expired_otp_is_rejected(seeded_client, log_capture):
    """The 10-minute TTL: a code that aged out answers like a bad one."""
    _seed_reset_account(seeded_client)
    seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    code = _otp_codes(log_capture.getvalue(), "dev.nine")[-1]
    conn = database.connect()
    try:
        with conn:
            conn.execute(
                "UPDATE password_reset_otps SET expires_at = ? WHERE consumed = 0",
                (sessions.iso_now_plus(-1),),
            )
    finally:
        conn.close()
    resp = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": code, "new_password": "a-brand-new-password"},
    )
    assert resp.status_code == 403
    conn = database.connect()
    try:
        assert json.loads(
            _audit_rows(conn, "password_reset_failed")[-1]["changes"]
        )["reason"] == "expired"
    finally:
        conn.close()


def test_a_new_request_invalidates_the_outstanding_code(seeded_client, log_capture):
    """Only the newest code is live: a second request supersedes the first."""
    _seed_reset_account(seeded_client)
    seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    first = _otp_codes(log_capture.getvalue(), "dev.nine")[-1]
    seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.nine"})
    second = _otp_codes(log_capture.getvalue(), "dev.nine")[-1]
    assert first != second

    stale = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": first, "new_password": "a-brand-new-password"},
    )
    assert stale.status_code == 403
    ok = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "dev.nine", "code": second, "new_password": "a-brand-new-password"},
    )
    assert ok.status_code == 200


# --- no enumeration on the reset endpoints -------------------------------------

def test_forgot_password_for_an_unknown_login_is_silent_but_recorded(seeded_client, log_capture):
    """200 like any other request; no code is issued; the attempt is still
    audited with a NULL actor (the operator-only trail, AUDIT.md §4)."""
    resp = seeded_client.post("/api/v1/auth/forgot-password", json={"login": "ghost.user"})
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
    assert _otp_codes(log_capture.getvalue(), "ghost.user") == []
    conn = database.connect()
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM password_reset_otps").fetchone()["n"] == 0
        row = _audit_rows(conn, "password_reset_requested")[-1]
        assert row["actor_id"] is None
        assert json.loads(row["changes"]) == {"login": "ghost.user"}
    finally:
        conn.close()


def test_reset_for_an_unknown_login_answers_like_a_bad_code(seeded_client):
    """No account-existence signal on the reset endpoint either."""
    resp = seeded_client.post(
        "/api/v1/auth/reset-password",
        json={"login": "ghost.user", "code": "123456", "new_password": "a-brand-new-password"},
    )
    assert resp.status_code == 403
    assert resp.json()["code"] == "permission_denied"
    assert resp.json()["detail"] == "That reset code is not valid."


# --- the first-run bootstrap --------------------------------------------------

def test_a_fresh_install_has_no_accounts_and_bootstrap_provisions_them(
    tmp_path, monkeypatch
):
    """Migration 0016 emptied the seeded workspace, so a pristine database has
    no accounts to sign in with - and the bootstrap endpoint is the only way to
    create one.

    The old invariant (four seeded accounts sharing one uniform argon2id hash)
    went with the seed: each install now chooses its own owner password.
    """
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "pristine.db"))
    database.run_migrations()
    with TestClient(app) as client:
        assert client.get("/api/v1/auth/bootstrap").json() == {"available": True}
        # Nothing to sign in with: the seeded logins are gone.
        for login_name in ("bean.boss", "maya.chen"):
            assert _login(client, login_name, "anything").status_code == 401

        resp = client.post("/api/v1/auth/bootstrap", json={
            "login": "owner", "display_name": "The Owner",
            "password": "owner-password-1",
        })
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["account"]["login"] == "owner"
        assert body["account"]["display_name"] == "The Owner"
        assert body["active_workspace_id"] == "workspace-beanboss"
        assert body["memberships"][0]["role"] == "manager"
        assert body["memberships"][0]["is_assignee"] is True

        # The password is hashed at rest and not derivable from the login.
        conn = database.connect()
        try:
            row = conn.execute(
                "SELECT password_hash FROM accounts WHERE login = 'owner'"
            ).fetchone()
        finally:
            conn.close()
        assert row["password_hash"].startswith("$argon2id$")
        assert sessions.verify_password(row["password_hash"], "owner") is False
        assert sessions.verify_password(
            row["password_hash"], "not-the-password") is False

        # One-shot: consumed, so the form is no longer offered and a replay
        # cannot mint a second owner.
        assert client.get("/api/v1/auth/bootstrap").json() == {"available": False}
        assert client.post("/api/v1/auth/bootstrap", json={
            "login": "second", "display_name": "Second",
            "password": "second-password-1",
        }).status_code == 409


def test_health_stays_open_without_a_session(seeded_client):
    """The liveness/readiness probes are not behind the session (DESIGN §5)."""
    assert seeded_client.get("/api/v1/health").status_code == 200
    assert seeded_client.get("/api/v1/health/ready").status_code == 200


# --- the shared audit helper ---------------------------------------------------

def test_audit_diff_helper_reports_only_what_changed():
    """AUDIT.md §2/§8: field-level diffs, bookkeeping excluded, [] when
    nothing changed."""
    before = {"id": "task-x", "title": "First", "status": "todo", "updated_at": "t0"}
    after = {"id": "task-x", "title": "First", "status": "done", "updated_at": "t1"}
    assert audit.diff_fields(before, after) == [
        {"field": "status", "before": "todo", "after": "done"}
    ]
    assert audit.diff_fields(after, dict(after)) == []
    assert audit.diff_fields(before, after, ignore=()) == [
        {"field": "status", "before": "todo", "after": "done"},
        {"field": "updated_at", "before": "t0", "after": "t1"},
    ]
    snapshot = audit.snapshot({"id": "task-x", "title": "First"})
    assert snapshot == [
        {"field": "id", "before": "task-x", "after": None},
        {"field": "title", "before": "First", "after": None},
    ]


# --- concurrency: the two single-shot operations (security review, Dec 2026) --


def test_first_run_bootstrap_is_single_shot_under_concurrency(tmp_path, monkeypatch):
    """Two simultaneous first-run requests with DIFFERENT logins: one wins.

    The claim check has to live inside the write transaction. Checked outside
    it, both requests read zero accounts and both insert - and because only
    `login` is UNIQUE, two different logins would each succeed, minting a
    second Manager and leaving the workspace assignee on whichever committed
    last.
    """
    import threading

    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "bootstrap-race.db"))
    database.run_migrations()

    # Clients are built BEFORE the threads. Entering `with TestClient(app)`
    # inside each thread runs the app lifespan concurrently, and both would
    # drive alembic over the same database file.
    clients = [TestClient(app), TestClient(app)]

    barrier = threading.Barrier(2, timeout=30)
    results: list[tuple[int, str]] = []
    lock = threading.Lock()

    def attempt(client, login_name: str) -> None:
        barrier.wait()  # release both at the same instant
        response = client.post("/api/v1/auth/bootstrap", json={
            "login": login_name,
            "display_name": login_name.replace(".", " ").title(),
            "password": "race-password-1",
        })
        code = ""
        if response.headers.get("content-type", "").startswith("application/json"):
            code = response.json().get("code", "")
        with lock:
            results.append((response.status_code, code))

    threads = [
        threading.Thread(target=attempt, args=(client, name))
        for client, name in zip(clients, ("race.one", "race.two"))
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert len(results) == 2, f"both attempts must report: {results}"
    winners = [r for r in results if r[0] == 200]
    losers = [r for r in results if r[0] == 409]
    assert len(winners) == 1, f"exactly one bootstrap may succeed, got {results}"
    assert len(losers) == 1, f"the other must be refused with 409, got {results}"
    assert losers[0][1] == "bootstrap_unavailable", losers

    conn = database.connect()
    try:
        accounts = [r["login"] for r in conn.execute("SELECT login FROM accounts")]
        members = conn.execute("SELECT COUNT(*) AS n FROM members").fetchone()["n"]
        managers = conn.execute(
            "SELECT COUNT(*) AS n FROM members WHERE role = 'manager'"
        ).fetchone()["n"]
        assignee = conn.execute(
            "SELECT assignee_member_id FROM workspaces"
        ).fetchone()["assignee_member_id"]
    finally:
        conn.close()

    assert len(accounts) == 1, f"exactly one account may exist: {accounts}"
    assert members == 1 and managers == 1, "exactly one Manager may be minted"
    assert assignee, "the surviving account must hold the workspace assignee"


def test_one_otp_cannot_reset_the_password_twice(seeded_client, log_capture):
    """Two concurrent resets presenting the SAME code: exactly one applies.

    The consume is conditional (unused, unexpired, under the attempt cap) and
    its rowcount must be exactly 1 before the password changes, so a second
    request cannot silently overwrite the first one's result.
    """
    import threading

    _seed_reset_account(seeded_client, login="dev.race", password="initial-password-1")
    seeded_client.post("/api/v1/auth/forgot-password", json={"login": "dev.race"})
    code = _otp_codes(log_capture.getvalue(), "dev.race")[-1]
    assert len(code) == 6

    # Built before the threads, as in the bootstrap race above.
    clients = [TestClient(app), TestClient(app)]

    barrier = threading.Barrier(2, timeout=30)
    statuses: list[int] = []
    lock = threading.Lock()

    def attempt(client, new_password: str) -> None:
        barrier.wait()
        response = client.post("/api/v1/auth/reset-password", json={
            "login": "dev.race", "code": code, "new_password": new_password,
        })
        with lock:
            statuses.append(response.status_code)

    passwords = ("first-race-password", "second-race-password")
    threads = [
        threading.Thread(target=attempt, args=(client, p))
        for client, p in zip(clients, passwords)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert sorted(statuses) == [200, 403], f"exactly one reset may win: {statuses}"

    # Exactly one of the two passwords is now the account's - not both, and not
    # whichever thread happened to commit last.
    conn = database.connect()
    try:
        stored = conn.execute(
            "SELECT password_hash FROM accounts WHERE login = 'dev.race'"
        ).fetchone()["password_hash"]
        consumed = conn.execute(
            "SELECT COUNT(*) AS n FROM password_reset_otps"
            " WHERE consumed = 1"
        ).fetchone()["n"]
    finally:
        conn.close()

    matches = [p for p in passwords if sessions.verify_password(stored, p)]
    assert len(matches) == 1, f"exactly one password may match: {matches}"
    assert consumed == 1, f"the code must be consumed exactly once: {consumed}"