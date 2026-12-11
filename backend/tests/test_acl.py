"""Authorization tests: the ACL matrix, server-enforced (task E39.6).

Contract: ``docs/auth/DESIGN.md`` §5 (the endpoint map), §6 (the matrix), §7
(tenancy). The UI mirrors the matrix (FRONTEND.md §6) but the server is the
only enforcer, so that is what these tests pin:

- every ``/api/v1/`` route requires a session (401 ``authentication_required``)
  except the health probes and the three open auth endpoints;
- a **Developer** may read everything, create tasks with any assignee, edit
  only the tasks assigned to them (Unassigned is Manager-only), post comments
  and reactions and create labels - and may never write an entity, delete a
  task, delete a label, change a role, set the workspace assignee, or touch
  backups (403 ``permission_denied``);
- a **Manager** may do all of it, but never changes their own role and never
  demotes the Member holding the workspace assignee (flagged #8/#9).

Run: ``uv run pytest backend/tests/test_acl.py -q``
"""
from __future__ import annotations

import pytest
from backend import database, sessions
from backend.api import app
from backend.events import utcnow_z
from backend.tests.conftest import TEST_PASSWORD
from backend.tests.test_api import member, project, seed, story, task, team
from fastapi.testclient import TestClient

#: A representative sweep of the protected surface: one route per router
#: family, plus the admin surface and the SSE channel.
PROTECTED_ROUTES = [
    ("GET", "/api/v1/workspace"),
    ("GET", "/api/v1/tasks"),
    ("GET", "/api/v1/projects"),
    ("GET", "/api/v1/stories"),
    ("GET", "/api/v1/teams"),
    ("GET", "/api/v1/members"),
    ("GET", "/api/v1/labels"),
    ("GET", "/api/v1/comments"),
    ("GET", "/api/v1/activities"),
    ("GET", "/api/v1/accounts"),
    ("GET", "/api/v1/workspaces"),
    ("GET", "/api/v1/backups"),
    ("GET", "/api/v1/events"),
]

OPEN_ROUTES = [("GET", "/api/v1/health"), ("GET", "/api/v1/health/ready")]


@pytest.fixture()
def seeded(manager_and_developer):
    """The Manager's minimal workspace plus the three tasks the task ACL
    turns on: one assigned to the Developer, one to someone else, one
    Unassigned."""
    world = manager_and_developer
    seed(world.client)  # team-a, member-a, project-a, story-a, task-a -> member-a
    for task_id, assignee in (
        ("task-dev", world.developer_member_id),
        ("task-other", "member-a"),
        ("task-unassigned", None),
    ):
        resp = world.client.post(
            "/api/v1/tasks", json=task(id=task_id, title=task_id, assignee_id=assignee)
        )
        assert resp.status_code == 201, resp.text
    return world


def _denied(resp, code: str = "permission_denied") -> None:
    assert resp.status_code == 403, f"{resp.status_code} {resp.text}"
    assert resp.json()["code"] == code


# --- the session requirement (DESIGN.md §5) -----------------------------------


def test_health_probes_stay_open_without_a_session():
    """Liveness/readiness are not behind the session (§5) - a probe must
    never depend on credentials."""
    with TestClient(app) as anon:
        for method, path in OPEN_ROUTES:
            assert getattr(anon, method.lower())(path).status_code == 200, path


def test_every_data_route_requires_a_session():
    """Fail-closed: an anonymous request to any /api/v1 data route - reads
    included - answers 401 authentication_required."""
    with TestClient(app) as anon:
        for method, path in PROTECTED_ROUTES:
            resp = getattr(anon, method.lower())(path)
            assert resp.status_code == 401, f"{path}: {resp.status_code} {resp.text}"
            assert resp.json()["code"] == "authentication_required", path


def test_anonymous_writes_are_refused_too():
    with TestClient(app) as anon:
        resp = anon.post("/api/v1/tasks", json=task())
        assert resp.status_code == 401
        assert resp.json()["code"] == "authentication_required"


def test_the_three_auth_endpoints_stay_open():
    """login / forgot-password / reset-password are reachable anonymously -
    otherwise nobody could ever sign in (§5). The 401/403s below come from the
    handlers (credential problems), not from the session requirement."""
    with TestClient(app) as anon:
        assert anon.post(
            "/api/v1/auth/login", json={"login": "nobody", "password": "x"}
        ).status_code == 401
        assert anon.post(
            "/api/v1/auth/forgot-password", json={"login": "nobody"}
        ).status_code == 200
        assert anon.post(
            "/api/v1/auth/reset-password",
            json={"login": "nobody", "code": "000000", "new_password": "whatever-1"},
        ).status_code == 403
        # The two session routes are NOT open.
        assert anon.post("/api/v1/auth/logout").status_code == 401
        assert anon.get("/api/v1/auth/me").status_code == 401


def test_an_account_without_a_membership_is_authenticated_but_not_authorized(
    tmp_path, monkeypatch
):
    """DESIGN.md §7: a valid session with no Member row answers 403
    ``no_workspace_membership`` (the UI's "no workspace access" state), not a
    silent empty workspace."""
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "nomem.db"))
    database.run_migrations()
    conn = database.connect()
    try:
        with conn:
            database.wipe_all(conn)
            now = utcnow_z()
            conn.execute(
                "INSERT INTO accounts (id, login, display_name, password_hash, email,"
                " created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)",
                ("account-ghost", "ghost.user", "Ghost User",
                 sessions.hash_password(TEST_PASSWORD), now, now),
            )
    finally:
        conn.close()
    with TestClient(app) as anon:
        resp = anon.post(
            "/api/v1/auth/login", json={"login": "ghost.user", "password": TEST_PASSWORD}
        )
        assert resp.status_code == 200  # the session is real ...
        assert resp.json()["memberships"] == []
        assert anon.get("/api/v1/auth/me").status_code == 200  # ... and readable
        for path in ("/api/v1/workspace", "/api/v1/tasks"):
            denied = anon.get(path)
            assert denied.status_code == 403, f"{path}: {denied.text}"
            assert denied.json()["code"] == "no_workspace_membership"


# --- entity writes are Manager-only (§6) ---------------------------------------


def test_developer_cannot_write_entities(seeded):
    """projects / stories / teams / members: "✗ always" for a Developer."""
    dev = seeded.developer
    writes = [
        ("post", "/api/v1/projects", project(id="project-x", name="X")),
        ("post", "/api/v1/stories", story(id="story-x", name="X")),
        ("post", "/api/v1/teams", team(id="team-x", name="X")),
        ("post", "/api/v1/members", member(id="member-x", name="X")),
    ]
    for method, path, body in writes:
        resp = getattr(dev, method)(path, json=body)
        _denied(resp)
        assert resp.json()["detail"] == "This action requires the Manager role.", path
    # Nothing was written: the roster is exactly what it was before.
    before_projects = len(dev.get("/api/v1/projects").json())
    before_teams = len(dev.get("/api/v1/teams").json())
    before_members = len(dev.get("/api/v1/members").json())
    _denied(dev.patch("/api/v1/projects/project-a", json=project(name="Renamed")))
    _denied(dev.delete("/api/v1/projects/project-a"))
    _denied(dev.patch("/api/v1/stories/story-a", json=story(name="Renamed")))
    _denied(dev.delete("/api/v1/stories/story-a"))
    _denied(dev.patch("/api/v1/teams/team-a", json=team(name="Renamed")))
    _denied(dev.delete("/api/v1/teams/team-a"))
    _denied(dev.patch("/api/v1/members/member-a", json=member(name="Renamed")))
    _denied(dev.delete("/api/v1/members/member-a"))
    assert len(dev.get("/api/v1/projects").json()) == before_projects
    assert len(dev.get("/api/v1/teams").json()) == before_teams
    assert len(dev.get("/api/v1/members").json()) == before_members


def test_manager_can_write_entities(seeded):
    """The matrix's other column: the same writes succeed for a Manager."""
    mgr = seeded.client
    assert mgr.post("/api/v1/projects", json=project(id="project-x", name="X")).status_code == 201
    assert mgr.post("/api/v1/teams", json=team(id="team-x", name="X")).status_code == 201
    updated = mgr.patch("/api/v1/projects/project-x", json=project(id="project-x", name="X2"))
    assert updated.status_code == 200 and updated.json()["name"] == "X2"
    assert mgr.delete("/api/v1/teams/team-x").status_code == 204


def test_developer_reads_everything(seeded):
    """Reads are open to both roles (§6 row 1)."""
    dev = seeded.developer
    for path in ("/api/v1/workspace", "/api/v1/tasks", "/api/v1/projects",
                 "/api/v1/stories", "/api/v1/teams", "/api/v1/members",
                 "/api/v1/labels", "/api/v1/activities", "/api/v1/accounts"):
        resp = dev.get(path)
        assert resp.status_code == 200, f"{path}: {resp.text}"


# --- the task rows of the matrix (§6) ------------------------------------------


def test_developer_can_create_a_task_with_any_assignee(seeded):
    """"Create task / sub-task (any assignee) | ✓ | ✓"."""
    resp = seeded.developer.post(
        "/api/v1/tasks", json=task(id="task-new", title="New", assignee_id="member-a")
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["assignee_id"] == "member-a"


def test_developer_can_edit_their_own_task(seeded):
    """D3: "only tasks assigned to them" - the own-task edit passes, fields
    and status alike."""
    resp = seeded.developer.patch(
        "/api/v1/tasks/task-dev",
        json=task(id="task-dev", title="Renamed by the developer",
                  assignee_id=seeded.developer_member_id, status="done"),
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["title"] == "Renamed by the developer"
    assert body["status"] == "done"


def test_developer_cannot_edit_another_members_task(seeded):
    _denied(seeded.developer.patch(
        "/api/v1/tasks/task-other",
        json=task(id="task-other", title="Hijacked", assignee_id="member-a", status="done"),
    ))
    assert seeded.developer.get("/api/v1/tasks/task-other").json()["title"] == "task-other"


def test_unassigned_tasks_are_manager_only(seeded):
    """No one "is" the assignee, so the own-tasks rule never matches an
    Unassigned task (DESIGN.md §6 note)."""
    _denied(seeded.developer.patch(
        "/api/v1/tasks/task-unassigned",
        json=task(id="task-unassigned", title="Claimed",
                  assignee_id=seeded.developer_member_id),
    ))
    # A Manager may pick it up.
    ok = seeded.client.patch(
        "/api/v1/tasks/task-unassigned",
        json=task(id="task-unassigned", title="Claimed",
                  assignee_id=seeded.developer_member_id),
    )
    assert ok.status_code == 200
    assert ok.json()["assignee_id"] == seeded.developer_member_id


def test_developer_cannot_reassign_a_task_into_their_own_arms(seeded):
    """The ACL reads the STORED assignee, never the payload's: reassigning
    someone else's task to yourself is not a way in."""
    _denied(seeded.developer.patch(
        "/api/v1/tasks/task-other",
        json=task(id="task-other", title="Steal",
                  assignee_id=seeded.developer_member_id),
    ))
    assert seeded.client.get("/api/v1/tasks/task-other").json()["assignee_id"] == "member-a"


def test_task_delete_is_manager_only(seeded):
    """"Delete task | ✓ | ✗ always" - even the Developer's own task."""
    _denied(seeded.developer.delete("/api/v1/tasks/task-dev"))
    assert seeded.developer.get("/api/v1/tasks/task-dev").status_code == 200
    assert seeded.client.delete("/api/v1/tasks/task-dev").status_code == 204
    assert seeded.developer.get("/api/v1/tasks/task-dev").status_code == 404


def test_manager_can_edit_any_task(seeded):
    for task_id, assignee in (("task-dev", seeded.developer_member_id),
                              ("task-other", "member-a"),
                              ("task-unassigned", None)):
        resp = seeded.client.patch(
            f"/api/v1/tasks/{task_id}",
            json=task(id=task_id, title=f"Manager edit {task_id}", assignee_id=assignee),
        )
        assert resp.status_code == 200, f"{task_id}: {resp.text}"


# --- comments, reactions, labels (§6) ------------------------------------------

_NOW = "2026-01-01T00:00:00Z"
_THUMBS_UP = "\U0001F44D"
_PARTY = "\U0001F389"


def _comment(id="comment-a", task_id="task-dev", author_id=None, body="Note"):
    return {"id": id, "task_id": task_id, "author_id": author_id, "body": body,
            "created_at": _NOW, "updated_at": _NOW}


def _label(id="label-a", name="Bug", color="#ff0000"):
    return {"id": id, "name": name, "color": color}


def test_both_roles_post_comments_and_create_labels(seeded):
    """“Post comments / toggle reactions / create labels | ✓ any | ✓ any”."""
    dev = seeded.developer
    created = dev.post("/api/v1/tasks/task-dev/comments",
                       json=_comment(id="comment-dev", author_id=seeded.developer_member_id))
    assert created.status_code == 201, created.text
    assert dev.post("/api/v1/labels", json=_label()).status_code == 201
    assert seeded.client.post("/api/v1/tasks/task-dev/comments",
                              json=_comment(id="comment-mgr")).status_code == 201
    assert seeded.client.post(
        "/api/v1/labels", json=_label(id="label-b", name="Chore")
    ).status_code == 201


def test_developer_deletes_and_edits_only_their_own_comment(seeded):
    """“Delete comment | ✓ any | only their own”; the edit path follows the
    same rule (flagged for the doc sync)."""
    dev = seeded.developer
    seeded.client.post("/api/v1/tasks/task-dev/comments",
                       json=_comment(id="comment-theirs", author_id="member-a"))
    dev.post("/api/v1/tasks/task-dev/comments",
             json=_comment(id="comment-mine", author_id=seeded.developer_member_id))

    _denied(dev.patch("/api/v1/comments/comment-theirs",
                      json=_comment(id="comment-theirs", author_id="member-a", body="Hijacked")))
    edited = dev.patch("/api/v1/comments/comment-mine",
                       json=_comment(id="comment-mine",
                                     author_id=seeded.developer_member_id, body="Edited"))
    assert edited.status_code == 200, edited.text

    _denied(dev.delete("/api/v1/comments/comment-theirs"))
    assert dev.delete("/api/v1/comments/comment-mine").status_code == 204
    # A Manager may clean up anything.
    assert seeded.client.delete("/api/v1/comments/comment-theirs").status_code == 204


def test_reaction_toggle_is_open_but_removing_another_is_not(seeded):
    """Toggling is “✓ any”; removing someone else's reaction follows the
    comment-ownership rule (flagged - the matrix is silent about it)."""
    dev = seeded.developer
    cid = "comment-c"
    seeded.client.post("/api/v1/tasks/task-dev/comments",
                       json=_comment(id=cid, author_id="member-a"))

    added = dev.post(f"/api/v1/comments/{cid}/reactions",
                     json={"author_id": seeded.developer_member_id, "emoji": _THUMBS_UP})
    assert added.status_code == 200 and added.json()["created"] is True

    # Toggling your own off and on again works (the matrix grants it) - and
    # the re-add mints a NEW reaction id, which is the one to delete later.
    assert dev.post(f"/api/v1/comments/{cid}/reactions",
                    json={"author_id": seeded.developer_member_id, "emoji": _THUMBS_UP}
                    ).json()["created"] is False
    readded = dev.post(f"/api/v1/comments/{cid}/reactions",
                       json={"author_id": seeded.developer_member_id, "emoji": _THUMBS_UP})
    assert readded.json()["created"] is True
    mine = readded.json()["reaction"]["id"]
    seeded.client.post(f"/api/v1/comments/{cid}/reactions",
                       json={"author_id": "member-a", "emoji": _PARTY})

    # The reaction roster rides the workspace document.
    doc = seeded.client.get("/api/v1/workspace").json()
    theirs = next(r for r in doc["comment_reactions"] if r["author_id"] == "member-a")
    _denied(dev.delete(f"/api/v1/comments/{cid}/reactions/{theirs['id']}"))
    # Their own they may remove; a Manager may remove anyone's.
    assert dev.delete(f"/api/v1/comments/{cid}/reactions/{mine}").status_code == 204
    assert seeded.client.delete(
        f"/api/v1/comments/{cid}/reactions/{theirs['id']}"
    ).status_code == 204


def test_label_delete_is_manager_only(seeded):
    """“delete label | ✓ | ✗” - a Developer may create labels, not remove
    them (the picker hides the control; the server refuses)."""
    seeded.developer.post("/api/v1/labels", json=_label(id="label-dev", name="Dev only"))
    _denied(seeded.developer.delete("/api/v1/labels/label-dev"))
    assert seeded.client.delete("/api/v1/labels/label-dev").status_code == 204


# --- role changes + the workspace assignee (§6, flagged #8/#9) -----------------


def test_role_change_is_manager_only(seeded):
    _denied(seeded.developer.patch("/api/v1/members/member-a/role", json={"role": "manager"}))


def test_a_manager_cannot_change_their_own_role(seeded):
    """Flagged #9 - the refusal string is what the inert UI row titles itself
    with."""
    resp = seeded.client.patch(
        f"/api/v1/members/{seeded.manager_member_id}/role", json={"role": "developer"}
    )
    _denied(resp)
    assert resp.json()["detail"] == "You can't change your own role."


def test_a_manager_can_change_another_members_role(seeded):
    resp = seeded.client.patch("/api/v1/members/member-a/role", json={"role": "manager"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["role"] == "manager"
    # An unknown role is a 422 (the wire vocabulary), not a 403.
    assert seeded.client.patch(
        "/api/v1/members/member-a/role", json={"role": "owner"}
    ).status_code == 422
    # A no-op (the same role) is accepted and changes nothing.
    assert seeded.client.patch(
        "/api/v1/members/member-a/role", json={"role": "manager"}
    ).status_code == 200


def test_demoting_the_workspace_assignee_is_blocked_until_reassigned(seeded):
    """Flagged #8: the Member holding the workspace assignee cannot be
    demoted while they hold it - FRONTEND.md §8 renders this string verbatim."""
    mgr = seeded.client
    created = mgr.post("/api/v1/members", json=member(
        id="member-mgr2", name="Second Manager", role="manager", team_ids=[],
    ))
    assert created.status_code == 201, created.text
    assert mgr.patch(
        "/api/v1/workspaces/workspace-beanboss",
        json={"assignee_member_id": "member-mgr2"},
    ).status_code == 200

    blocked = mgr.patch("/api/v1/members/member-mgr2/role", json={"role": "developer"})
    _denied(blocked)
    assert blocked.json()["detail"] == "Reassign the workspace assignee first."

    # Clear the responsibility, and the demotion goes through.
    assert mgr.patch(
        "/api/v1/workspaces/workspace-beanboss", json={"assignee_member_id": None}
    ).status_code == 200
    ok = mgr.patch("/api/v1/members/member-mgr2/role", json={"role": "developer"})
    assert ok.status_code == 200 and ok.json()["role"] == "developer"


def test_workspace_assignee_invariants(seeded):
    """The same-workspace-manager invariant (§6): only a Manager may set it,
    only onto a manager-role Member of that workspace, and clearing is
    allowed."""
    mgr = seeded.client
    _denied(seeded.developer.patch(
        "/api/v1/workspaces/workspace-beanboss",
        json={"assignee_member_id": seeded.developer_member_id},
    ))
    ok = mgr.patch(
        "/api/v1/workspaces/workspace-beanboss",
        json={"assignee_member_id": seeded.manager_member_id},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["assignee_member_id"] == seeded.manager_member_id
    # A developer-role Member is not a valid target.
    wrong_role = mgr.patch(
        "/api/v1/workspaces/workspace-beanboss", json={"assignee_member_id": "member-a"}
    )
    _denied(wrong_role)
    assert "is not a Manager" in wrong_role.json()["detail"]
    # An unknown member is a reference error, not a permission error.
    unknown = mgr.patch(
        "/api/v1/workspaces/workspace-beanboss", json={"assignee_member_id": "member-ghost"}
    )
    assert unknown.status_code == 422 and unknown.json()["code"] == "unknown_reference"
    # Clearing it is allowed (Manager).
    assert mgr.patch(
        "/api/v1/workspaces/workspace-beanboss", json={"assignee_member_id": None}
    ).status_code == 200


# --- tenancy (§7) + the admin surface and roster (§5) --------------------------


def test_a_workspace_outside_the_session_is_unreachable(seeded):
    """Tenancy (§7): a session acts in its ACTIVE workspace only - it cannot
    activate one it is not a member of, nor change another's assignee."""
    conn = database.connect()
    try:
        with conn:
            conn.execute(
                "INSERT INTO workspaces (id, name, created_at, updated_at)"
                " VALUES ('workspace-other', 'Other', ?, ?)", (_NOW, _NOW),
            )
            conn.execute(
                "INSERT INTO members (id, name, workspace_id, role, account_id, created_at,"
                " updated_at, capacity_hours_per_day) VALUES"
                " ('member-other', 'Other Manager', 'workspace-other', 'manager', NULL,"
                " ?, ?, 8)", (_NOW, _NOW),
            )
    finally:
        conn.close()

    refused = seeded.client.post("/api/v1/workspaces/workspace-other/activate")
    _denied(refused)
    assert refused.json()["detail"] == "You are not a member of that workspace."

    denied = seeded.client.patch(
        "/api/v1/workspaces/workspace-other", json={"assignee_member_id": "member-other"}
    )
    _denied(denied)
    assert "active workspace" in denied.json()["detail"]

    # And the roster lists only my memberships.
    listed = seeded.client.get("/api/v1/workspaces").json()
    assert [m["workspace_id"] for m in listed] == ["workspace-beanboss"]


def test_backups_are_manager_only(seeded):
    """Flagged #10: a backup is a full copy of the database and a restore
    replaces the live file - neither is a Developer capability."""
    _denied(seeded.developer.get("/api/v1/backups"))
    _denied(seeded.developer.post("/api/v1/backups"))
    assert seeded.client.get("/api/v1/backups").status_code == 200


def test_accounts_never_carry_a_hash(seeded):
    """DESIGN §9: {id, login, display_name, email} only - the roster powers
    the People badges and must not be a credential leak."""
    resp = seeded.developer.get("/api/v1/accounts")
    assert resp.status_code == 200
    rows = resp.json()
    assert rows, "the fixture identities are accounts"
    for row in rows:
        assert set(row) == {"id", "login", "display_name", "email"}
    assert "password_hash" not in resp.text
    assert "$argon2" not in resp.text


def test_workspaces_lists_my_memberships(seeded):
    listed = seeded.client.get("/api/v1/workspaces").json()
    assert len(listed) == 1
    assert listed[0]["workspace_id"] == "workspace-beanboss"
    assert listed[0]["role"] == "manager"
    assert listed[0]["member_id"] == seeded.manager_member_id
    # The Developer sees the same single workspace, with their own role.
    dev = seeded.developer.get("/api/v1/workspaces").json()
    assert dev[0]["role"] == "developer"
    assert dev[0]["member_id"] == seeded.developer_member_id


def test_activating_a_workspace_is_idempotent_and_keeps_the_document_readable(seeded):
    resp = seeded.client.post("/api/v1/workspaces/workspace-beanboss/activate")
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"status": "ok", "active_workspace_id": "workspace-beanboss"}
    assert seeded.client.post("/api/v1/workspaces/workspace-beanboss/activate").status_code == 200
    assert seeded.client.get("/api/v1/workspace").status_code == 200


def test_activating_an_unknown_workspace_is_404(seeded):
    resp = seeded.client.post("/api/v1/workspaces/workspace-nope/activate")
    assert resp.status_code == 404 and resp.json()["code"] == "not_found"