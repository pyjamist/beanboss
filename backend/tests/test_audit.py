"""Audit-trail tests (task E39.6; contract ``docs/auth/AUDIT.md``).

The product requirement these pin: *the database must support point-in-time
who-changed-what SQL queries*. Per AUDIT.md §2/§3 the trail is one row per
mutation, written **inside the mutation's own transaction**, with:

- ``create`` -> ``changes`` NULL (the row is the record),
- ``update`` -> field-level diffs, only fields that actually changed,
- ``delete`` -> the full-row snapshot (the only surviving copy),
- actor = the session's account, workspace = the mutation's workspace.

And per §8: a failed mutation leaves no audit row (the two commit or roll
back together), and an update that changes nothing writes ``[]``.

Run: ``uv run pytest backend/tests/test_audit.py -q``
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from backend import database
from backend.tests.conftest import TEST_MANAGER_LOGIN
from backend.tests.test_api import member, project, seed, story, task, team


def _rows(conn, action: str | None = None) -> list:
    """The trail in INSERTION order (AUDIT.md §2: ``timestamp, rowid`` - the
    second-precision timestamps tie within a second)."""
    sql = "SELECT * FROM audit_events"
    params: tuple = ()
    if action is not None:
        sql += " WHERE action = ?"
        params = (action,)
    return conn.execute(sql + " ORDER BY timestamp, rowid", params).fetchall()


def _count(conn) -> int:
    return conn.execute("SELECT COUNT(*) AS n FROM audit_events").fetchone()["n"]


def _account_id(conn, login: str = TEST_MANAGER_LOGIN) -> str:
    row = conn.execute("SELECT id FROM accounts WHERE login = ?", (login,)).fetchone()
    assert row is not None, f"no account for {login}"
    return row["id"]


def _new_rows(conn, before: int) -> list:
    """The rows written since ``before`` (the trail is append-only)."""
    return _rows(conn)[before:]


def _changes(row) -> object:
    return json.loads(row["changes"]) if row["changes"] is not None else None


@pytest.fixture()
def trail(client):
    """A seeded workspace + a handle on the audit trail.

    ``client`` is signed in as the Manager, so the sign-in itself already
    wrote one ``account_login`` row; every test measures DELTAS, not absolutes.
    """
    conn = database.connect()
    try:
        seed(client)  # team-a, member-a, project-a, story-a, task-a
        yield SimpleNamespace(
            client=client,
            conn=conn,
            account_id=_account_id(conn),
            workspace_id=database.DEFAULT_WORKSPACE_ID,
        )
    finally:
        conn.close()


# --- the three mutation kinds (AUDIT.md §2) ------------------------------------


def test_create_writes_one_row_with_no_diff(trail):
    """A create's row IS the record: ``changes`` NULL, the action names the
    mutation, the actor and the workspace are attributed."""
    conn = trail.conn
    before = _count(conn)
    resp = trail.client.post(
        "/api/v1/projects", json=project(id="project-audit", name="Audited")
    )
    assert resp.status_code == 201, resp.text

    rows = _new_rows(conn, before)
    assert len(rows) == 1, [r["action"] for r in rows]
    row = rows[0]
    assert row["action"] == "project_created"
    assert row["actor_id"] == trail.account_id
    assert row["workspace_id"] == trail.workspace_id
    assert row["entity_type"] == "project"
    assert row["entity_id"] == "project-audit"
    assert row["changes"] is None
    assert row["id"].startswith("audit-")  # the DDL's id CHECK
    assert row["timestamp"].endswith("Z")


def test_update_writes_only_the_fields_that_changed(trail):
    """Field-level diffs and nothing else: service-stamped bookkeeping
    (``updated_at``, ``status_changed_at``) never reads as an actor change."""
    conn = trail.conn
    before = _count(conn)
    resp = trail.client.patch("/api/v1/tasks/task-a", json=task(id="task-a", title="Renamed"))
    assert resp.status_code == 200, resp.text

    rows = _new_rows(conn, before)
    assert len(rows) == 1
    row = rows[0]
    assert row["action"] == "task_updated"
    assert row["actor_id"] == trail.account_id
    assert row["entity_type"] == "task" and row["entity_id"] == "task-a"
    assert _changes(row) == [{"field": "title", "before": "First", "after": "Renamed"}]


def test_a_status_change_diffs_the_status_only(trail):
    conn = trail.conn
    before = _count(conn)
    resp = trail.client.patch(
        "/api/v1/tasks/task-a", json=task(id="task-a", title="First", status="done")
    )
    assert resp.status_code == 200, resp.text
    row = _new_rows(conn, before)[0]
    assert row["action"] == "task_updated"
    # status_changed_at is service-stamped and mirrors status: excluded.
    assert _changes(row) == [{"field": "status", "before": "todo", "after": "done"}]


def test_an_update_that_changes_nothing_writes_an_empty_diff(trail):
    """AUDIT.md §8 pins this: ``[]``, not NULL - the mutation happened, the
    actor changed nothing."""
    conn = trail.conn
    before = _count(conn)
    current = trail.client.get("/api/v1/tasks/task-a").json()
    resp = trail.client.patch("/api/v1/tasks/task-a", json=current)
    assert resp.status_code == 200, resp.text
    row = _new_rows(conn, before)[0]
    assert _changes(row) == []


def test_delete_snapshots_the_full_row(trail):
    """The audit row is the only surviving copy of a deleted entity.

    (An EMPTY project: the seeded project-a still has task-a linked, and the
    RESTRICT guard refuses that delete - 409 project_referenced.)
    """
    conn = trail.conn
    assert trail.client.post(
        "/api/v1/projects", json=project(id="project-empty", name="Empty")
    ).status_code == 201
    before = _count(conn)
    assert trail.client.delete("/api/v1/projects/project-empty").status_code == 204

    rows = _new_rows(conn, before)
    assert len(rows) == 1
    row = rows[0]
    assert row["action"] == "project_deleted"
    assert row["entity_type"] == "project" and row["entity_id"] == "project-empty"
    changes = _changes(row)
    assert isinstance(changes, list) and changes
    by_field = {entry["field"]: entry["before"] for entry in changes}
    # Every column of the deleted row, diff-shaped (after is always None).
    assert {"id", "name", "description", "status", "progress", "created_at",
            "updated_at"} <= set(by_field)
    assert all(entry["after"] is None for entry in changes)
    assert by_field["id"] == "project-empty"
    assert by_field["name"] == "Empty"
    # And the entity is really gone.
    assert trail.client.get("/api/v1/projects/project-empty").status_code == 404


# --- atomicity: the row and the mutation commit or fail together (§3) ----------


def test_a_rejected_reference_writes_no_row(trail):
    conn = trail.conn
    before = _count(conn)
    bad = trail.client.patch(
        "/api/v1/tasks/task-a", json=task(id="task-a", title="First", project_id="project-nope")
    )
    assert bad.status_code == 422 and bad.json()["code"] == "unknown_reference"
    assert _count(conn) == before


def test_a_cycle_rejected_by_the_ddl_writes_no_row(trail):
    """The trigger fires INSIDE the transaction: the 409 is answered and the
    audit row rolls back with the mutation."""
    conn = trail.conn
    assert trail.client.post(
        "/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-a"])
    ).status_code == 201
    before = _count(conn)  # task-b's create is committed; the update must not add

    closing = trail.client.patch(
        "/api/v1/tasks/task-a", json=task(id="task-a", title="First", depends_on=["task-b"])
    )
    assert closing.status_code == 409, closing.text
    assert _count(conn) == before
    # The rejected write left no trace in the feed either (one transaction).
    assert conn.execute(
        "SELECT COUNT(*) AS n FROM activities WHERE entity_id = 'task-a'"
        " AND type = 'task_updated'"
    ).fetchone()["n"] == 0


def test_a_successful_mutation_writes_the_feed_event_and_the_audit_row_together(trail):
    """The pairing that makes the trail trustworthy: both land in the same
    commit, so neither can describe a state the other contradicts."""
    conn = trail.conn
    before = _count(conn)
    feed_before = conn.execute("SELECT COUNT(*) AS n FROM activities").fetchone()["n"]
    assert trail.client.post(
        "/api/v1/projects", json=project(id="project-pair", name="Paired")
    ).status_code == 201
    assert len(_new_rows(conn, before)) == 1
    assert conn.execute("SELECT COUNT(*) AS n FROM activities").fetchone()["n"] == feed_before + 1


def test_a_permission_denial_never_reaches_the_trail(manager_and_developer):
    """A 403 is refused before the transaction opens."""
    conn = database.connect()
    try:
        seed(manager_and_developer.client)  # a task that exists to be refused
        before = _count(conn)
        denied = manager_and_developer.developer.delete("/api/v1/tasks/task-a")
        assert denied.status_code == 403
        assert _count(conn) == before
    finally:
        conn.close()


# --- every write point is covered (AUDIT.md §3) ---------------------------------


def test_every_create_router_is_audited(trail):
    """One row per create, the documented action, the actor and the workspace
    attributed - table-driven over the create endpoints."""
    client = trail.client
    conn = trail.conn
    cases = [
        ("teams", team(id="team-z", name="Z"), "team_created", "team"),
        ("members", member(id="member-z", name="Z"), "member_created", "member"),
        ("projects", project(id="project-z", name="Z"), "project_created", "project"),
        ("stories", story(id="story-z", name="Z"), "story_created", "story"),
        ("labels", {"id": "label-z", "name": "Z", "color": "#00ff00"}, "label_created", "label"),
    ]
    for collection, body, action, entity in cases:
        before = _count(conn)
        assert client.post(f"/api/v1/{collection}", json=body).status_code == 201, collection
        rows = _new_rows(conn, before)
        assert len(rows) == 1, f"{collection}: {[r['action'] for r in rows]}"
        assert rows[0]["action"] == action, collection
        assert rows[0]["entity_type"] == entity, collection
        assert rows[0]["actor_id"] == trail.account_id
        assert rows[0]["workspace_id"] == trail.workspace_id
        assert rows[0]["changes"] is None


def test_every_delete_router_snapshots_the_row(trail):
    """Deletes carry the full-row snapshot (the only surviving copy). Each
    row is created here: every test gets its own database."""
    client = trail.client
    conn = trail.conn
    for collection, body in (
        ("labels", {"id": "label-z", "name": "Z", "color": "#00ff00"}),
        ("stories", story(id="story-z", name="Z")),
        ("projects", project(id="project-z", name="Z")),
        ("members", member(id="member-z", name="Z")),
        ("teams", team(id="team-z", name="Z")),
    ):
        assert client.post(f"/api/v1/{collection}", json=body).status_code == 201, collection
    for collection, entity_id, action, entity in (
        ("labels", "label-z", "label_deleted", "label"),
        ("stories", "story-z", "story_deleted", "story"),
        ("projects", "project-z", "project_deleted", "project"),
        ("members", "member-z", "member_deleted", "member"),
        ("teams", "team-z", "team_deleted", "team"),
    ):
        before = _count(conn)
        assert client.delete(f"/api/v1/{collection}/{entity_id}").status_code == 204, collection
        rows = _new_rows(conn, before)
        assert len(rows) == 1, f"{collection}: {[r['action'] for r in rows]}"
        assert rows[0]["action"] == action, collection
        assert rows[0]["entity_type"] == entity
        assert rows[0]["entity_id"] == entity_id
        changes = _changes(rows[0])
        assert isinstance(changes, list) and changes, collection
        assert all(entry["after"] is None for entry in changes)
        fields = {e["field"] for e in changes}
        assert {"id", "name"} <= fields, collection
        if collection != "labels":
            # labels are the one table without timestamps (id, name, color,
            # workspace_id) - every other entity snapshots its clock columns.
            assert {"created_at", "updated_at"} <= fields, collection


def test_role_assignee_and_activation_are_audited(trail):
    """The three admin actions, each with its documented payload (§4)."""
    client = trail.client
    conn = trail.conn
    client.post("/api/v1/members", json=member(
        id="member-mgr2", name="Second Manager", role="manager", team_ids=[]
    ))

    before = _count(conn)
    assert client.patch("/api/v1/members/member-mgr2/role",
                        json={"role": "developer"}).status_code == 200
    row = _new_rows(conn, before)[0]
    assert row["action"] == "member_role_changed"
    assert row["entity_type"] == "member" and row["entity_id"] == "member-mgr2"
    assert _changes(row) == {"from": "manager", "to": "developer"}

    # The workspace assignee: onto a manager-role Member, then cleared.
    client.patch("/api/v1/members/member-mgr2/role", json={"role": "manager"})
    before = _count(conn)
    assert client.patch("/api/v1/workspaces/workspace-beanboss",
                        json={"assignee_member_id": "member-mgr2"}).status_code == 200
    row = _new_rows(conn, before)[0]
    assert row["action"] == "workspace_assignee_changed"
    assert row["entity_type"] == "workspace"
    assert _changes(row) == {"from": None, "to": "member-mgr2"}

    before = _count(conn)
    assert client.post("/api/v1/workspaces/workspace-beanboss/activate").status_code == 200
    row = _new_rows(conn, before)[0]
    assert row["action"] == "workspace_activated"
    assert _changes(row)["to"] == "workspace-beanboss"


# --- attribution, the cookbook query, and payload validity ----------------------


def test_the_actor_is_the_sessions_account(manager_and_developer):
    """Attribution follows the session, not the data: each role's writes are
    attributed to that role's account."""
    world = manager_and_developer
    conn = database.connect()
    try:
        seed(world.client)
        world.client.post("/api/v1/tasks", json=task(
            id="task-dev", title="Dev", assignee_id=world.developer_member_id
        ))
        developer_account = _account_id(conn, "test.developer")

        before = _count(conn)
        edited = world.developer.patch(
            "/api/v1/tasks/task-dev",
            json=task(id="task-dev", title="Dev edited",
                      assignee_id=world.developer_member_id),
        )
        assert edited.status_code == 200, edited.text
        rows = _new_rows(conn, before)
        assert len(rows) == 1
        assert rows[0]["action"] == "task_updated"
        assert rows[0]["actor_id"] == developer_account  # the Developer, not the Manager
        assert rows[0]["workspace_id"] == database.DEFAULT_WORKSPACE_ID

        before = _count(conn)
        assert world.client.patch(
            "/api/v1/tasks/task-dev",
            json=task(id="task-dev", title="Manager edited",
                      assignee_id=world.developer_member_id),
        ).status_code == 200
        assert _new_rows(conn, before)[0]["actor_id"] == _account_id(conn)
    finally:
        conn.close()


def test_the_canonical_who_changed_what_query(trail):
    """AUDIT.md §6's first query, run for real: a task's whole history in
    insertion order, and the field-level readback over ``json_each``."""
    conn = trail.conn
    client = trail.client
    client.patch("/api/v1/tasks/task-a", json=task(id="task-a", title="First edit"))
    client.patch(
        "/api/v1/tasks/task-a",
        json=task(id="task-a", title="First edit", status="done"),
    )
    client.delete("/api/v1/tasks/task-a")

    history = conn.execute(
        "SELECT timestamp, actor_id, action, changes FROM audit_events"
        " WHERE entity_type = 'task' AND entity_id = 'task-a'"
        " ORDER BY timestamp, rowid"
    ).fetchall()
    assert [r["action"] for r in history] == [
        "task_created", "task_updated", "task_updated", "task_deleted",
    ]
    assert {r["actor_id"] for r in history} == {trail.account_id}
    assert all(r["timestamp"].endswith("Z") for r in history)

    # The field-level query (§6): the diffs, read back out of the JSON.
    fields = conn.execute(
        "SELECT json_each.value ->> '$.field' AS field,"
        " json_each.value ->> '$.before' AS before,"
        " json_each.value ->> '$.after' AS after"
        " FROM audit_events, json_each(audit_events.changes)"
        " WHERE entity_type = 'task' AND entity_id = 'task-a'"
        " AND action = 'task_updated' ORDER BY audit_events.timestamp, audit_events.rowid"
    ).fetchall()
    by_field = {row["field"]: (row["before"], row["after"]) for row in fields}
    assert by_field["title"] == ("First", "First edit")
    assert by_field["status"] == ("todo", "done")
    # Service-stamped bookkeeping never appears as an actor change.
    assert "updated_at" not in by_field and "status_changed_at" not in by_field


def test_every_changes_payload_is_valid_json(trail):
    """The trail is queried with SQL (``json_each``), so every payload must
    parse - or be NULL (a create)."""
    conn = trail.conn
    client = trail.client
    # A workout across the routers, so the sweep has something to read.
    client.post("/api/v1/teams", json=team(id="team-q", name="Q"))
    client.post("/api/v1/labels", json={"id": "label-q", "name": "Q", "color": "#00ff00"})
    client.patch("/api/v1/tasks/task-a", json=task(id="task-a", title="Swept"))
    client.post("/api/v1/tasks/task-a/comments", json={
        "id": "comment-q", "task_id": "task-a", "author_id": "member-a", "body": "q",
        "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z",
    })
    client.delete("/api/v1/labels/label-q")

    seen_diffs = 0
    seen_snapshots = 0
    for row in _rows(conn):
        if row["changes"] is None:
            continue
        payload = json.loads(row["changes"])  # raises on malformed JSON
        if row["action"].endswith("_deleted"):
            assert isinstance(payload, list) and all(e["after"] is None for e in payload)
            seen_snapshots += 1
        else:
            assert isinstance(payload, list)
            seen_diffs += 1
    # The workout produced one update diff and one delete snapshot (the
    # fixture's seed creates are all NULL-payload creates).
    assert seen_diffs >= 1 and seen_snapshots >= 1