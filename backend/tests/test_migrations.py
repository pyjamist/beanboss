"""Migration-chain tests (User Login epic, E39.1 + E39.3).

Each test drives the real alembic chain against a temp database (BEANBOSS_DB,
the conftest pattern) and asserts the migration's contract. Run:
    python3 -m pytest backend/tests -q
"""
from __future__ import annotations

import os

from alembic import command
from alembic.config import Config

from backend import database

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
INI_PATH = os.path.join(ROOT, "alembic.ini")

#: Every table that exists before 0012 - their row counts must not change.
PRE_0012_TABLES = (
    "teams", "owners", "projects", "stories", "tasks", "task_dependencies",
    "activities", "labels", "task_labels", "task_comments", "comment_reactions",
)
NEW_0012_TABLES = ("accounts", "sessions", "password_reset_otps", "audit_events")


def _cfg() -> Config:
    cfg = Config(INI_PATH)
    cfg.set_main_option("script_location", os.path.join(ROOT, "backend", "migrations"))
    return cfg


def test_migration_0012_is_additive(tmp_path, monkeypatch):
    """0012 leaves every pre-existing table and row untouched and adds the
    five auth/tenancy tables + the seeded workspace (docs/auth/DESIGN.md §2).

    Pinned to the 0012 revision (not head): 0013 deliberately rebuilds the
    tenant tables, so the additivity contract is asserted at the point in the
    chain where 0012 lands."""
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "additive.db"))
    cfg = _cfg()
    command.upgrade(cfg, "0011")
    conn = database.connect()
    try:
        before = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                  for t in PRE_0012_TABLES}
        # sqlite3.Row has no value equality - compare plain tuples.
        before_tasks = [tuple(r) for r in
                        conn.execute("SELECT id, title, status FROM tasks ORDER BY id")]
    finally:
        conn.close()

    command.upgrade(cfg, "0012")
    assert database.current_revision() == "0012"

    conn = database.connect()
    try:
        after = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                 for t in PRE_0012_TABLES}
        after_tasks = [tuple(r) for r in
                       conn.execute("SELECT id, title, status FROM tasks ORDER BY id")]
        assert before == after
        assert before_tasks == after_tasks
        assert [tuple(r) for r in conn.execute(
            "SELECT id, name FROM workspaces")] == [("workspace-beanboss", "BeanBoss")]
        for t in NEW_0012_TABLES:
            assert conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] == 0
    finally:
        conn.close()


def test_fresh_install_reaches_head_and_leaves_an_empty_workspace(
    tmp_path, monkeypatch
):
    """A pristine database runs the whole chain to head (0016).

    Migration 0016 re-baselines the initial workspace to EMPTY: the tenancy
    root survives (every tenant table's ``workspace_id NOT NULL`` needs it, and
    bootstrap joins the owner to it) and no content does. Determinism still
    holds - the same chain always produces the same empty baseline.
    """
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "fresh.db"))
    database.run_migrations()
    assert database.current_revision() == "0016"
    conn = database.connect()
    try:
        assert conn.execute("SELECT COUNT(*) FROM workspaces").fetchone()[0] == 1
        assert [tuple(r) for r in conn.execute(
            "SELECT id, name FROM workspaces")] == [
            ("workspace-beanboss", "BeanBoss")]
        for table in ("teams", "members", "projects", "stories", "tasks",
                      "task_dependencies", "activities", "accounts"):
            assert conn.execute(
                f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0, table
        assert conn.execute(
            "SELECT assignee_member_id FROM workspaces").fetchone()[0] is None
    finally:
        conn.close()


def test_migration_0013_preserves_rows(tmp_path, monkeypatch):
    """0013 is the E-R cutover (docs/auth/DESIGN.md §2): every pre-0013 row
    survives with rewritten ids/vocabulary. E39.3 AC: counts, rewritten ids,
    unchanged prose, junction == old team_id links."""
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "er.db"))
    cfg = _cfg()
    command.upgrade(cfg, "0012")
    conn = database.connect()
    try:
        # Plant an owner-vocabulary activity so the rewrite + prose-preservation
        # assertions have a real subject (the 0002 seed has none).
        conn.execute(
            "INSERT INTO activities (id, type, entity_type, entity_id, entity_label,"
            " message, timestamp) VALUES ('act-owner-test', 'owner_created', 'owner',"
            " 'owner-maya-chen', 'Maya Chen', 'Owner “Maya Chen” created',"
            " '2026-01-02T00:00:00Z')"
        )
        conn.commit()
        before_owners = {r["id"]: r["team_id"]
                         for r in conn.execute("SELECT id, team_id FROM owners")}
        before_tasks = {r["id"]: r["owner_id"]
                        for r in conn.execute("SELECT id, owner_id FROM tasks")}
        before_types = {r["id"]: r["type"]
                        for r in conn.execute("SELECT id, type FROM activities")}
        before_counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                         for t in ("teams", "owners", "projects", "stories",
                                   "tasks", "activities")}
        before_prose = sorted(r["message"]
                              for r in conn.execute("SELECT message FROM activities"))
    finally:
        conn.close()

    # Upgrade only as far as 0015: 0016 re-baselines a fresh database to
    # EMPTY, which would erase the very rows this test is about. The
    # owner->member preservation it asserts happens at 0013.
    command.upgrade(cfg, "0015")
    assert database.current_revision() == "0015"

    conn = database.connect()
    try:
        # People: owners -> members, ids rewritten, every legacy member a
        # developer (+ the seeded Bean Boss manager).
        members = {r["id"]: r["role"]
                   for r in conn.execute("SELECT id, role FROM members")}
        assert len(members) == len(before_owners) + 1
        for old_id in before_owners:
            new_id = "member-" + old_id[len("owner-"):]
            assert members[new_id] == "developer"
        assert members["member-bean-boss"] == "manager"
        # Junction == the old team_id links (the seed adds Bean Boss's).
        junction = {(r[0], r[1]) for r in
                    conn.execute("SELECT member_id, team_id FROM member_teams")}
        expected = {("member-" + oid[len("owner-"):], tid)
                    for oid, tid in before_owners.items()}
        assert expected <= junction
        assert junction - expected == {("member-bean-boss", "team-beanboss-core")}
        # Tasks: the assignment survives, rewritten; counts preserved.
        tasks = {r["id"]: r["assignee_id"]
                 for r in conn.execute("SELECT id, assignee_id FROM tasks")}
        assert len(tasks) == before_counts["tasks"]
        for tid, old_owner in before_tasks.items():
            assert tasks[tid] == "member-" + old_owner[len("owner-"):]
        # Activities: counts preserved (+1 seed event), the planted row's
        # vocabulary rewritten, prose UNCHANGED (history).
        after_types = {r["id"]: (r["type"], r["entity_type"], r["entity_id"])
                       for r in conn.execute(
                           "SELECT id, type, entity_type, entity_id FROM activities")}
        assert after_types["act-owner-test"] == (
            "member_created", "member", "member-maya-chen")
        for aid, old_type in before_types.items():
            expected_type = ("member_" + old_type[len("owner_"):])
            if old_type.startswith("owner_"):
                assert after_types[aid][0] == expected_type
            else:
                assert after_types[aid][0] == old_type
        after_prose = sorted(r["message"]
                             for r in conn.execute("SELECT message FROM activities"))
        assert len(after_prose) == before_counts["activities"] + 1
        # The one addition is the seed event; everything else is verbatim.
        after_prose.remove("Member “Bean Boss” added")
        assert after_prose == before_prose
        # Tenant counts preserved (+ the workspace scoping column).
        for t in ("teams", "projects", "stories"):
            assert conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] == before_counts[t]
        for t in ("teams", "projects", "stories", "tasks", "activities", "members"):
            stray = conn.execute(
                f"SELECT COUNT(*) FROM {t} WHERE workspace_id <> 'workspace-beanboss'"
            ).fetchone()[0]
            assert stray == 0, f"{t} has rows outside the seeded workspace"
        # The seed: the workspace assignee + the audit rows.
        assert conn.execute(
            "SELECT assignee_member_id FROM workspaces WHERE id='workspace-beanboss'"
        ).fetchone()[0] == "member-bean-boss"
        assert conn.execute(
            "SELECT COUNT(*) FROM audit_events WHERE id LIKE 'audit-e39-seed-%'"
        ).fetchone()[0] == 9
    finally:
        conn.close()