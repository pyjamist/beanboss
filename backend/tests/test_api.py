"""API tests for the BeanBoss FastAPI service layer.

Covers, per AGENTS.md: every CRUD endpoint, the business rules the service
owns (required project/story links, dependency DAG + done-gate, RESTRICT
deletes, SET NULL deletes, activity feed + cap, derived progress), and the
wire validation (422s). Run: python3 -m pytest backend/tests -q
"""
from __future__ import annotations

from backend import database
from backend.tests.conftest import TEST_MANAGER_MEMBER_ID

NOW = "2026-01-01T00:00:00Z"


def team(id="team-a", name="Core", created=NOW):
    return {"id": id, "name": name, "description": "", "created_at": created, "updated_at": created}


def member(id="member-a", name="Maya Chen", team_ids=None, created=NOW,
           role="developer", account_id=None):
    # Wire v1.4 Member: team_ids is the many-to-many membership (D6), role is
    # the per-workspace privilege, account_id the optional login link (the
    # auth domain - accounts live outside the workspace document).
    return {
        "id": id, "name": name,
        "team_ids": ["team-a"] if team_ids is None else team_ids,
        "role": role, "account_id": account_id,
        "created_at": created, "updated_at": created,
    }


def project(id="project-a", name="App", created=NOW):
    return {
        "id": id, "name": name, "description": "", "status": "active",
        "progress": 0, "created_at": created, "updated_at": created,
    }


def story(id="story-a", name="Enablements", created=NOW):
    return {"id": id, "name": name, "description": "", "progress": 0,
            "created_at": created, "updated_at": created}


def task(id="task-a", title="First", assignee_id="member-a", project_id="project-a",
         story_id="story-a", status="todo", depends_on=None, created=NOW):
    return {
        "id": id, "title": title, "description": "", "assignee_id": assignee_id,
        # Required links (wire v1.2): the defaults point at the seeded
        # project/story, so ordinary task creation stays one call.
        "project_id": project_id, "story_id": story_id, "status": status,
        "priority": "high", "due_date": "2026-02-01", "depends_on": depends_on or [],
        "created_at": created, "updated_at": created,
        # Server-owned: the service derives the real value (created_at on
        # create, the service clock on status change) and ignores the echo.
        "status_changed_at": created,
    }


def seed(client):
    """Create a minimal workspace (1 team, 1 member, 1 project, 1 story,
    1 task) through the public CRUD endpoints."""
    for method, path, body in (
        ("post", "/api/v1/teams", team()),
        ("post", "/api/v1/members", member()),
        ("post", "/api/v1/projects", project()),
        ("post", "/api/v1/stories", story()),
        ("post", "/api/v1/tasks", task(project_id="project-a", story_id="story-a")),
    ):
        resp = client.post(path, json=body)
        assert resp.status_code == 201, f"{path}: {resp.status_code} {resp.text}"


# --- meta / workspace -------------------------------------------------------

def test_migrations_restore_the_empty_baseline(tmp_path, monkeypatch):
    """The alembic set must reproduce the recorded initial state in a pristine
    database - and since migration 0016 that state is EMPTY.

    A fresh install used to inherit the 19-task demonstration workspace. It now
    gets the tenancy root and nothing else, and the first-run bootstrap
    (``POST /api/v1/auth/bootstrap``) provisions the owner. That is the
    contract a downloader depends on, so it is asserted here as well as in
    backend/tests/test_bootstrap.py.
    """
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "pristine.db"))
    database.run_migrations()
    conn = database.connect()
    try:
        tables = ("teams", "members", "member_teams", "projects", "stories",
                  "tasks", "task_dependencies", "labels", "task_labels",
                  "task_comments", "comment_reactions", "activities",
                  "accounts", "sessions", "password_reset_otps",
                  "audit_events", "login_failures")
        counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                  for t in tables}
        workspaces = [tuple(r) for r in conn.execute(
            "SELECT id, name FROM workspaces")]
        assignee = conn.execute(
            "SELECT assignee_member_id FROM workspaces").fetchone()[0]
    finally:
        conn.close()

    assert counts == {t: 0 for t in tables}, counts
    # The root survives on purpose: every tenant table's workspace_id NOT NULL
    # needs it, and bootstrap joins the new account to it.
    assert [w[0] for w in workspaces] == ["workspace-beanboss"]
    assert assignee is None, "the root must not point at a seeded Member"


def test_health(client):
    resp = client.get("/api/v1/health")
    assert resp.status_code == 200 and resp.json() == {"status": "ok"}


def test_cors_echoes_an_allowlisted_origin(client):
    """An origin on the allowlist gets the CORS headers, simple and preflight."""
    origin = "http://localhost:3030"
    resp = client.get("/api/v1/health", headers={"Origin": origin})
    assert resp.status_code == 200
    assert resp.headers.get("access-control-allow-origin") == origin
    preflight = client.options(
        "/api/v1/tasks",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert preflight.status_code == 200
    assert "POST" in preflight.headers.get("access-control-allow-methods", "")


def test_cors_does_not_echo_a_foreign_origin(client):
    """Security review P0: the wildcard was replaced by an allowlist, so an
    unlisted origin must not be echoed on a credentialed response."""
    origin = "http://other-machine.lan:3030"
    resp = client.get("/api/v1/health", headers={"Origin": origin})
    assert resp.status_code == 200
    assert "access-control-allow-origin" not in resp.headers
    preflight = client.options(
        "/api/v1/tasks",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert "access-control-allow-origin" not in preflight.headers


def test_mutation_from_a_foreign_origin_is_rejected(client):
    """The Origin guard in api.py rejects a cross-origin mutation outright -
    defence in depth behind SameSite=Lax and the CORS allowlist."""
    resp = client.post("/api/v1/tasks",
                       headers={"Origin": "http://evil.example"}, json={})
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "origin_not_allowed"
    # A mutation with NO Origin header (curl, scripts, and every other test in
    # this suite) must still be accepted - the session cookie authenticates it.
    ok = client.post("/api/v1/tasks", json={})
    assert ok.status_code != 403


def test_empty_workspace_is_empty_document(client):
    # 200 + empty document (not a 404) - an unpopulated database is a valid
    # state, and a first page load must stay console-error-free. The workspace
    # ROOT survives the wipe (tenancy FK target), so the v1.4 document carries
    # its block; every collection is empty. The fixture's signed-in identity
    # is plumbing, not data, so it is filtered out of the members assertion.
    resp = client.get("/api/v1/workspace")
    assert resp.status_code == 200
    body = resp.json()
    members = [m for m in body["members"] if m["id"] != TEST_MANAGER_MEMBER_ID]
    assert body["teams"] == [] and body["tasks"] == [] and members == []
    assert body["schema_version"] == "1.4"  # wire v1.4 (members/workspace, migration 0013)
    assert body["workspace"]["id"] == "workspace-beanboss"
    assert body["workspace"]["assignee_member_id"] is None  # the wipe unassigned it


def test_put_then_get_roundtrip(client):
    seed(client)
    resp = client.get("/api/v1/workspace")
    assert resp.status_code == 200
    body = resp.json()
    assert body["schema_version"] == "1.4"  # wire v1.4 (members/workspace, migration 0013)
    assert [t["id"] for t in body["tasks"]] == ["task-a"]
    assert body["tasks"][0]["project_id"] == "project-a"
    assert body["tasks"][0]["depends_on"] == []


def test_get_resources_empty_lists(client):
    for path in ("/teams", "/members", "/projects", "/stories", "/tasks", "/activities"):
        resp = client.get(f"/api/v1{path}")
        assert resp.status_code == 200, path
        rows = resp.json()
        if path == "/members":
            # The fixture's signed-in identity is plumbing, not workspace data.
            rows = [m for m in rows if m["id"] != TEST_MANAGER_MEMBER_ID]
        assert rows == [], path


# --- CRUD per resource ------------------------------------------------------

def test_team_crud(client):
    seed(client)
    created = client.post("/api/v1/teams", json=team(id="team-b", name="Second"))
    assert created.status_code == 201 and created.json()["id"] == "team-b"
    ids = {t["id"] for t in client.get("/api/v1/teams").json()}
    assert ids == {"team-a", "team-b"}
    assert client.get("/api/v1/teams/team-b").status_code == 200
    patched = client.patch("/api/v1/teams/team-b", json=team(id="team-b", name="Renamed"))
    assert patched.status_code == 200 and patched.json()["name"] == "Renamed"
    assert client.delete("/api/v1/teams/team-b").status_code == 204
    assert client.get("/api/v1/teams/team-b").status_code == 404


def test_member_crud_and_unknown_team(client):
    seed(client)
    assert client.post("/api/v1/members", json=member(id="member-b", name="Sam Okafor")).status_code == 201
    bad = client.post("/api/v1/members", json=member(id="member-c", name="X", team_ids=["team-none"]))
    assert bad.status_code == 422 and "unknown team" in bad.json()["detail"]
    assert client.patch("/api/v1/members/member-b", json=member(id="member-b", name="Sam O.")).json()["name"] == "Sam O."
    assert client.delete("/api/v1/members/member-b").status_code == 204
    assert client.get("/api/v1/members/member-b").status_code == 404


def test_member_capacity_wire_validation(client):
    # wire v1.3: capacity_hours_per_day is a 0 < h <= 24 field with an 8h
    # server default; the form's bounds are enforced at the wire too.
    seed(client)
    missing = client.post("/api/v1/members", json=member(id="member-b", name="Sam"))
    assert missing.status_code == 201
    assert missing.json()["capacity_hours_per_day"] == 8.0  # default
    explicit = client.post(
        "/api/v1/members",
        json={**member(id="member-c", name="Robin"), "capacity_hours_per_day": 6.5},
    )
    assert explicit.status_code == 201
    assert explicit.json()["capacity_hours_per_day"] == 6.5
    edited = client.patch(
        "/api/v1/members/member-c",
        json={**member(id="member-c", name="Robin"), "capacity_hours_per_day": 7.5},
    )
    assert edited.json()["capacity_hours_per_day"] == 7.5
    for bad_value in (0, -2, 24.1):
        bad = client.post(
            "/api/v1/members",
            json={**member(id="member-x", name="X"), "capacity_hours_per_day": bad_value},
        )
        assert bad.status_code == 422, f"capacity {bad_value} must be a 422"
    assert client.delete("/api/v1/members/member-b").status_code == 204
    assert client.delete("/api/v1/members/member-c").status_code == 204


def test_task_effort_wire_validation(client):
    # wire v1.3: estimated_effort_hours is hours > 0 with an 8h server
    # default (initialized at creation); the forms' bounds hold at the wire.
    seed(client)
    missing = client.post("/api/v1/tasks", json=task(id="task-b", title="B"))
    assert missing.status_code == 201
    assert missing.json()["estimated_effort_hours"] == 8.0  # default
    explicit = client.post(
        "/api/v1/tasks",
        json={**task(id="task-c", title="C"), "estimated_effort_hours": 40},
    )
    assert explicit.status_code == 201
    assert explicit.json()["estimated_effort_hours"] == 40.0
    edited = client.patch(
        "/api/v1/tasks/task-c",
        json={**task(id="task-c", title="C"), "estimated_effort_hours": 12},
    )
    assert edited.json()["estimated_effort_hours"] == 12.0
    for bad_value in (0, -4):
        bad = client.post(
            "/api/v1/tasks",
            json={**task(id="task-x", title="X"), "estimated_effort_hours": bad_value},
        )
        assert bad.status_code == 422, f"effort {bad_value} must be a 422"


def test_project_and_story_crud(client):
    seed(client)
    assert client.post("/api/v1/projects", json=project(id="project-b", name="B")).status_code == 201
    assert client.post("/api/v1/stories", json=story(id="story-b", name="B")).status_code == 201
    assert client.patch("/api/v1/projects/project-b", json=project(id="project-b", name="B2")).json()["name"] == "B2"
    assert client.patch("/api/v1/stories/story-b", json=story(id="story-b", name="B2")).json()["name"] == "B2"
    assert client.delete("/api/v1/projects/project-b").status_code == 204
    assert client.delete("/api/v1/stories/story-b").status_code == 204
    assert client.get("/api/v1/projects/project-b").status_code == 404


# --- task business rules ----------------------------------------------------

def test_task_create_unknown_assignee_and_dependency(client):
    seed(client)
    bad_assignee = client.post("/api/v1/tasks", json=task(id="task-b", title="B", assignee_id="member-none"))
    assert bad_assignee.status_code == 422 and "unknown member" in bad_assignee.json()["detail"]
    bad_dep = client.post("/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-none"]))
    assert bad_dep.status_code == 422 and "unknown task" in bad_dep.json()["detail"]


def test_task_cycle_rejected(client):
    seed(client)
    assert client.post("/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-a"])).status_code == 201
    cyc = client.patch("/api/v1/tasks/task-a", json=task(title="First", depends_on=["task-b"]))
    assert cyc.status_code == 409 and "cycle" in cyc.json()["detail"].lower()


def test_task_self_dependency_rejected(client):
    seed(client)
    # A self-reference is a 1-node cycle: the no-cycle trigger fires with the
    # cycle message (it runs before the self-dependency CHECK).
    resp = client.post("/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-b"]))
    assert resp.status_code == 409 and "cycle" in resp.json()["detail"].lower()


def test_task_done_while_blocked(client):
    seed(client)
    client.post("/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-a"]))
    blocked = client.patch("/api/v1/tasks/task-b",
                           json=task(id="task-b", title="B", status="done", depends_on=["task-a"]))
    assert blocked.status_code == 409 and "blocked" in blocked.json()["detail"]


def test_task_done_when_unblocked(client):
    seed(client)
    client.post("/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-a"]))
    assert client.patch("/api/v1/tasks/task-a", json=task(title="First", status="done")).status_code == 200
    ok = client.patch("/api/v1/tasks/task-b",
                      json=task(id="task-b", title="B", status="done", depends_on=["task-a"]))
    assert ok.status_code == 200
    messages = [e["message"] for e in client.get("/api/v1/activities").json()]
    assert "Task “First” marked as Done" in messages
    assert "Task “B” marked as Done" in messages


def test_task_status_changed_at_lifecycle(client):
    """status_changed_at is server-owned: = created_at on create, rewritten to
    the service clock exactly when the status changed, preserved (client echo
    never trusted) on non-status updates."""
    seed(client)
    created = client.get("/api/v1/tasks/task-a").json()
    assert created["status_changed_at"] == created["created_at"]

    # A status change (dialog / row menu / board drag all PATCH the status)
    # rewrites it to the service clock - different from the seeded value.
    assert client.patch(
        "/api/v1/tasks/task-a", json=task(title="First", status="in_progress")
    ).status_code == 200
    moved = client.get("/api/v1/tasks/task-a").json()
    assert moved["status"] == "in_progress"
    assert moved["status_changed_at"] != created["status_changed_at"]
    moved_value = moved["status_changed_at"]

    # A non-status PATCH preserves the stored value even when the client
    # echoes a stale one.
    stale = task(title="Renamed only", status="in_progress")
    stale["status_changed_at"] = created["status_changed_at"]
    assert client.patch("/api/v1/tasks/task-a", json=stale).status_code == 200
    kept = client.get("/api/v1/tasks/task-a").json()
    assert kept["title"] == "Renamed only"
    assert kept["status_changed_at"] == moved_value


def test_task_status_changed_at_in_workspace(client):
    """The workspace document carries a present status_changed_at on every task."""
    seed(client)
    client.post("/api/v1/tasks", json=task(id="task-b", title="B"))
    doc = client.get("/api/v1/workspace").json()
    assert doc["tasks"]
    assert all(t["status_changed_at"] for t in doc["tasks"])
    assert all(t["status_changed_at"] for t in
               client.get("/api/v1/tasks").json())


def test_task_mutations_return_the_server_stored_row(client):
    """E38.1: POST/PATCH answer with the stored row, never the client echo.

    The service-owned status_changed_at must carry the service's value, so
    the browser's instant apply (the mutation response) cannot paint a stale
    server-owned field even for the moment before the full snapshot lands -
    the echo window used to show the client's old status_changed_at until
    the refresh corrected it (and stayed wrong when the refresh failed)."""
    seed(client)
    created = client.post("/api/v1/tasks", json=task(id="task-b", title="B")).json()
    stored = client.get("/api/v1/tasks/task-b").json()
    assert created == stored  # the create response IS the stored row

    # A status change re-stamps status_changed_at on the server clock; the
    # request body echoes a stale value and it must not come back.
    stale = "2020-01-01T00:00:00Z"
    moved = client.patch(
        "/api/v1/tasks/task-b",
        json={**task(id="task-b", title="B", status="done"), "status_changed_at": stale},
    ).json()
    assert moved["status"] == "done"
    assert moved["status_changed_at"] != stale
    assert moved == client.get("/api/v1/tasks/task-b").json()  # the row, verbatim

    # A non-status update keeps the stored value in the response too.
    kept = client.patch(
        "/api/v1/tasks/task-b",
        json={**task(id="task-b", title="B renamed", status="done"),
              "status_changed_at": stale},
    ).json()
    assert kept["title"] == "B renamed"
    assert kept["status_changed_at"] == moved["status_changed_at"]


def test_task_delete_and_dependency_edges(client):
    seed(client)
    client.post("/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-a"]))
    assert client.delete("/api/v1/tasks/task-a").status_code == 204
    remaining = client.get("/api/v1/tasks/task-b").json()
    assert remaining["depends_on"] == []  # the edge to the deleted task is gone
    messages = [e["message"] for e in client.get("/api/v1/activities").json()]
    assert "Task “First” deleted" in messages


def test_delete_keeps_workspace_valid(client):
    """Regression: deleting a task used to leave its past activity events
    referencing a missing id; the wire contract only allows *_deleted events
    to dangle, so GET /workspace (response_model=WorkspaceDocument) would
    500 on validation and the browser could never load the workspace again."""
    seed(client)
    client.patch("/api/v1/tasks/task-a", json=task(title="First", status="in_progress"))
    assert client.delete("/api/v1/tasks/task-a").status_code == 204
    resp = client.get("/api/v1/workspace")
    assert resp.status_code == 200, resp.text
    assert resp.json()["tasks"] == []
    assert any(e["type"] == "task_deleted" for e in resp.json()["activities"])


def test_delete_purges_stale_events_keeps_tombstone(client):
    seed(client)
    client.patch("/api/v1/tasks/task-a", json=task(title="First", status="in_progress"))
    assert client.delete("/api/v1/tasks/task-a").status_code == 204
    for entity in client.get("/api/v1/activities").json():
        if entity["entity_id"] == "task-a":
            assert entity["type"] == "task_deleted"


# --- delete guards (RESTRICT) and SET NULL ----------------------------------

def test_delete_member_with_tasks_refused(client):
    seed(client)
    resp = client.delete("/api/v1/members/member-a")
    assert resp.status_code == 409 and "reassign the 1 task assigned to them first" in resp.json()["detail"]


def test_delete_team_cascades_memberships(client):
    """Wire v1.4 / flagged interpretation #2: deleting a team CASCADES its
    memberships - the members survive (they just lose the team link). This
    replaces the old blocking guard ("move or delete its N owners first")."""
    seed(client)
    assert client.delete("/api/v1/teams/team-a").status_code == 204
    survivor = client.get("/api/v1/members/member-a")
    assert survivor.status_code == 200
    assert survivor.json()["team_ids"] == []


def test_delete_project_refused_while_tasks_linked(client):
    seed(client)
    resp = client.delete("/api/v1/projects/project-a")
    assert resp.status_code == 409
    assert "move the 1 task it contains first" in resp.json()["detail"]
    assert client.get("/api/v1/tasks/task-a").json()["project_id"] == "project-a"


def test_delete_story_refused_while_tasks_linked(client):
    seed(client)
    resp = client.delete("/api/v1/stories/story-a")
    assert resp.status_code == 409
    assert "move the 1 task it contains first" in resp.json()["detail"]
    assert client.get("/api/v1/tasks/task-a").json()["story_id"] == "story-a"


def test_delete_empty_project_still_works(client):
    seed(client)
    client.post("/api/v1/projects", json=project(id="project-b", name="B"))
    assert client.delete("/api/v1/projects/project-b").status_code == 204
    assert client.get("/api/v1/projects/project-b").status_code == 404


# --- activity feed -----------------------------------------------------------

def test_activity_messages_match_client(client):
    seed(client)
    client.post("/api/v1/members", json=member(id="member-b", name="Robin Alvarez"))
    client.post("/api/v1/tasks", json=task(id="task-b", title="B", project_id="project-a"))
    client.patch("/api/v1/tasks/task-b", json=task(id="task-b", title="B", status="paused", project_id="project-a"))
    # Assert the pre-delete wording before the member goes away: deleting an
    # entity purges its past events (only the *_deleted tombstone remains).
    messages = [e["message"] for e in client.get("/api/v1/activities").json()]
    assert "Member “Robin Alvarez” added" in messages
    assert "Task “B” created" in messages
    assert "Task “B” moved to Paused" in messages
    client.delete("/api/v1/members/member-b")
    messages = [e["message"] for e in client.get("/api/v1/activities").json()]
    assert "Member “Robin Alvarez” removed" in messages
    assert "Member “Robin Alvarez” added" not in messages


def test_activity_cap_50(client):
    seed(client)
    for i in range(55):
        client.post("/api/v1/tasks", json=task(id=f"task-cap-{i}", title=f"Cap {i}"))
    assert len(client.get("/api/v1/activities").json()) == 50


# --- derived progress ---------------------------------------------------------

def test_project_and_story_progress_sync(client):
    seed(client)
    client.post("/api/v1/tasks", json=task(id="task-b", title="B", project_id="project-a", story_id="story-a"))
    client.patch("/api/v1/tasks/task-a",
                 json=task(title="First", status="done", project_id="project-a", story_id="story-a"))
    assert client.get("/api/v1/projects/project-a").json()["progress"] == 50
    assert client.get("/api/v1/stories/story-a").json()["progress"] == 50
    client.patch("/api/v1/tasks/task-b",
                 json=task(id="task-b", title="B", status="done", project_id="project-a", story_id="story-a"))
    assert client.get("/api/v1/projects/project-a").json()["progress"] == 100
    assert client.get("/api/v1/stories/story-a").json()["progress"] == 100


def test_empty_project_keeps_manual_progress(client):
    seed(client)
    client.post("/api/v1/projects", json={**project(id="project-b", name="B"), "progress": 42})
    client.patch("/api/v1/tasks/task-a", json=task(title="First", status="done"))
    assert client.get("/api/v1/projects/project-b").json()["progress"] == 42


# --- wire validation -----------------------------------------------------------

def test_invalid_task_payloads_rejected(client):
    seed(client)
    assert client.post("/api/v1/tasks", json={**task(id="task-b", title="B"), "status": "nope"}).status_code == 422
    assert client.post("/api/v1/tasks", json={**task(id="task-c", title="C"), "due_date": "2026-13-01"}).status_code == 422
    assert client.post("/api/v1/tasks", json=task(id="project-bad", title="D")).status_code == 422
    # Required links (wire v1.2): missing or null project/story are 422.
    missing_project = task(id="task-e", title="E")
    del missing_project["project_id"]
    assert client.post("/api/v1/tasks", json=missing_project).status_code == 422
    assert client.post("/api/v1/tasks", json={**task(id="task-f", title="F"), "story_id": None}).status_code == 422
    # Same on update: an existing task cannot lose its project/story.
    assert client.patch("/api/v1/tasks/task-a", json={**task(title="First"), "project_id": None}).status_code == 422
    assert client.post("/api/v1/tasks", json={**task(id="task-d", title="E"), "bogus": 1}).status_code == 422


def test_duplicate_id_conflict(client):
    seed(client)
    resp = client.post("/api/v1/teams", json=team())
    assert resp.status_code == 409 and "already exists" in resp.json()["detail"]


