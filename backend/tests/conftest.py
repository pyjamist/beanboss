"""Test fixtures: a fully migrated database per test, signed in.

The alembic migration set (schema + initial data) is applied, then every row
is wiped - so tests exercise the real endpoints without depending on the
initial data, and each test starts from the same clean state.

Since the User Login cutover (task E39.6) every ``/api/v1/`` route requires a
session, so the fixtures sign in: ``client`` is a **Manager** (the
full-permission role - what the pre-auth suite effectively exercised), and
``developer_client`` is a **Developer** for the ACL matrix. Both identities
are inserted directly after the wipe (the migration's own seed accounts are
wiped with everything else); ``seed_identity`` is the shared helper for tests
that need more people.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

import pytest
from fastapi.testclient import TestClient

from backend import database, sessions
from backend.api import app
from backend.events import utcnow_z
from backend.routers import auth as auth_router

#: The one password the test identities use. It is a fixture value, not a
#: deployment secret (the seeded accounts' password is documented nowhere).
TEST_PASSWORD = "test-password"

TEST_MANAGER_LOGIN = "test.manager"
TEST_DEVELOPER_LOGIN = "test.developer"

#: The fixture identities' member ids (``seed_identity`` derives them from the
#: login). Tests that assert an EMPTY collection filter these out: the
#: signed-in identity is fixture plumbing, not workspace data.
TEST_MANAGER_MEMBER_ID = "member-test-manager"
TEST_DEVELOPER_MEMBER_ID = "member-test-developer"


@pytest.fixture(autouse=True)
def _isolate_database(tmp_path, monkeypatch):
    """Give EVERY test its own database, so none can touch a real one.

    Several tests build ``TestClient(app)`` directly without setting
    ``BEANBOSS_DB``. That resolved to the developer's database
    (``data/beanboss.db``) and wrote into it: a bad-login row into
    ``login_failures``, and - because the previous session-wide fixture ran
    ``DELETE FROM login_failures`` against "whatever database is current" -
    rows deleted from it too.

    The old mitigation emptied the throttle table once per session, which
    papered over the symptom: after five runs a leaked row hit the limit and a
    test answered 429 instead of 401. Isolation is the cure - with a fresh
    database per test no lockout can be inherited at all, so the session-wide
    clear is removed rather than merely left unused.

    Fixtures that need a specific database (``client``,
    ``developer_client``, ``manager_and_developer``) set the variable
    themselves afterwards and still win.
    """
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "isolated.db"))


@pytest.fixture(autouse=True)
def _otp_logging_for_the_suite(monkeypatch):
    """Opt the SUITE in to OTP logging - the trusted local environment.

    ``auth.log_otp_codes`` now defaults to false (a reset code in a collected
    log is a credential), and the forgot-password tests read the code out of
    the structured log exactly as an operator would. Rather than lean on a
    permissive default, the suite states the exception explicitly - the same
    opt-in a deployment has to make, so the tests exercise the real mechanism.

    ``test_otp_logging_is_gated_by_config`` still overrides it to false and
    asserts the suppression, so the gate itself stays covered.
    """
    monkeypatch.setenv("BEANBOSS_LOG_OTP_CODES", "1")


@pytest.fixture(autouse=True)
def _reset_process_state():
    """Reset the in-memory auth state around every test.

    The throttle counters are durable now (see above), so this only clears
    what is still per-process: the sliding session-refresh cache, and the
    throttle's own reset hook (a no-op since 0015, kept for the API it
    exposes).
    """
    auth_router.reset_throttle()
    sessions.reset_touch_cache()
    yield
    auth_router.reset_throttle()
    sessions.reset_touch_cache()


def seed_identity(
    conn,
    *,
    login: str,
    role: str,
    name: str | None = None,
    member_id: str | None = None,
    account_id: str | None = None,
    password: str = TEST_PASSWORD,
    workspace_id: str | None = None,
) -> tuple[str, str]:
    """Insert an account + its Member row in the (kept) workspace root.

    Returns ``(member_id, account_id)``. The Member row is what makes the
    account authorizable: without one, every data route answers 403
    ``no_workspace_membership`` (DESIGN.md section 7).
    """
    member_id = member_id or f"member-{login.replace('.', '-')}"
    account_id = account_id or f"account-{login.replace('.', '-')}"
    now = utcnow_z()
    conn.execute(
        "INSERT INTO accounts (id, login, display_name, password_hash, email,"
        " created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)",
        (account_id, login, name or login, sessions.hash_password(password), now, now),
    )
    conn.execute(
        "INSERT INTO members (id, name, workspace_id, role, account_id, created_at,"
        " updated_at, capacity_hours_per_day) VALUES (?, ?, ?, ?, ?, ?, ?, 8)",
        (
            member_id,
            name or login,
            workspace_id or database.DEFAULT_WORKSPACE_ID,
            role,
            account_id,
            now,
            now,
        ),
    )
    return member_id, account_id


def _sign_in(client: TestClient, login: str, password: str = TEST_PASSWORD) -> None:
    """Log in and assert it worked - a fixture that failed silently would
    turn every test into a confusing 401."""
    resp = client.post("/api/v1/auth/login", json={"login": login, "password": password})
    assert resp.status_code == 200, f"test identity could not sign in: {resp.text}"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """A TestClient against a fresh, migrated-but-empty temp database, signed
    in as a Manager."""
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "test.db"))
    database.run_migrations()
    conn = database.connect()
    with conn:
        database.wipe_all(conn)
        seed_identity(conn, login=TEST_MANAGER_LOGIN, role="manager")
    conn.close()
    with TestClient(app) as c:
        _sign_in(c, TEST_MANAGER_LOGIN)
        yield c


@pytest.fixture()
def developer_client(tmp_path, monkeypatch):
    """The same, signed in as a **Developer** - the restricted role the ACL
    matrix (DESIGN.md section 6) is written about."""
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "dev.db"))
    database.run_migrations()
    conn = database.connect()
    with conn:
        database.wipe_all(conn)
        seed_identity(conn, login=TEST_DEVELOPER_LOGIN, role="developer")
    conn.close()
    with TestClient(app) as c:
        _sign_in(c, TEST_DEVELOPER_LOGIN)
        yield c


@pytest.fixture()
def manager_and_developer(tmp_path, monkeypatch):
    """One database, two signed-in clients: a **Manager** and a **Developer**.

    The ACL matrix is about what a Developer may NOT do to data the Manager
    created, so both roles must see the same workspace - separate databases
    (as the single-role fixtures use) cannot express that.

    Returns a namespace with ``client`` (Manager), ``developer``,
    ``manager_member_id`` and ``developer_member_id``.
    """
    from types import SimpleNamespace

    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "acl.db"))
    database.run_migrations()
    conn = database.connect()
    try:
        with conn:
            database.wipe_all(conn)
            manager_member, _manager_account = seed_identity(
                conn, login=TEST_MANAGER_LOGIN, role="manager", name="Test Manager"
            )
            developer_member, _developer_account = seed_identity(
                conn, login=TEST_DEVELOPER_LOGIN, role="developer", name="Test Developer"
            )
    finally:
        conn.close()
    manager = TestClient(app)
    _sign_in(manager, TEST_MANAGER_LOGIN)
    developer = TestClient(app)
    _sign_in(developer, TEST_DEVELOPER_LOGIN)
    return SimpleNamespace(
        client=manager,
        developer=developer,
        manager_member_id=manager_member,
        developer_member_id=developer_member,
    )


@pytest.fixture()
def manager_member_id(client) -> str:
    """The fixture Manager's member id - the tests that need "the acting
    member" (assignees, comment authors) read it from here."""
    conn = database.connect()
    try:
        row = conn.execute(
            "SELECT id FROM members WHERE account_id ="
            " (SELECT id FROM accounts WHERE login = ?)",
            (TEST_MANAGER_LOGIN,),
        ).fetchone()
        assert row is not None, "the fixture Manager has no Member row"
        return row["id"]
    finally:
        conn.close()