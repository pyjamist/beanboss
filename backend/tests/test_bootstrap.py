"""First-run bootstrap (migration 0016 + POST /api/v1/auth/bootstrap).

A fresh install is EMPTY: 0 projects, 0 stories, 0 tasks, 0 accounts. The
workspace root survives because every tenant table's ``workspace_id NOT NULL``
requires it, and bootstrap is the only way to mint the first Manager - there
is no signup for an existing workspace and no other route that can.

These tests cover the whole point of the feature: that someone who clones the
repo can actually use it afterwards, not merely that the endpoint answers.
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend import database
from backend.api import app

PASSWORD = "bootstrap-password-1"

#: Fixed client-supplied timestamps, as every other fixture in this suite uses.
NOW = "2026-12-11T00:00:00Z"


@pytest.fixture()
def empty_client(tmp_path, monkeypatch):
    """A client against a freshly migrated, EMPTY database - no sign-in."""
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "empty.db"))
    database.run_migrations()
    with TestClient(app) as client:
        yield client


def _counts(client):
    conn = database.connect()
    try:
        return {
            t: conn.execute(f"SELECT COUNT(*) AS n FROM {t}").fetchone()["n"]
            for t in ("accounts", "members", "projects", "stories", "tasks",
                      "workspaces", "sessions")
        }
    finally:
        conn.close()


def _bootstrap(client, login="owner", name="Owner", password=PASSWORD):
    return client.post("/api/v1/auth/bootstrap", json={
        "login": login, "display_name": name, "password": password,
    })


def test_a_fresh_install_is_empty(empty_client):
    """The premise: nothing to browse, and nobody to sign in as."""
    assert _counts(empty_client) == {
        "accounts": 0, "members": 0, "projects": 0, "stories": 0,
        "tasks": 0, "workspaces": 1, "sessions": 0,
    }


def test_bootstrap_reports_available_then_consumed(empty_client):
    assert empty_client.get("/api/v1/auth/bootstrap").json() == {"available": True}
    assert _bootstrap(empty_client).status_code == 200
    # The login is normalised exactly as /auth/login normalises it.
    assert empty_client.get("/api/v1/auth/bootstrap").json() == {"available": False}


def test_bootstrap_creates_a_manager_and_signs_them_in(empty_client):
    resp = _bootstrap(empty_client, login="  Owner@Example ", name="  The Owner  ")
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    # The wire format is snake_case; the browser converts to camelCase
    # (src/lib/api.ts), so an assertion here must use the transport names.
    assert payload["account"]["login"] == "owner@example"
    assert payload["account"]["display_name"] == "The Owner"
    assert len(payload["memberships"]) == 1
    assert payload["memberships"][0]["role"] == "manager"
    assert payload["memberships"][0]["is_assignee"] is True
    assert payload["active_workspace_id"] == payload["memberships"][0]["workspace_id"]

    counts = _counts(empty_client)
    assert counts["accounts"] == 1 and counts["members"] == 1
    # The session is open, so /auth/me works with the cookie the call set.
    assert empty_client.get("/api/v1/auth/me").status_code == 200


def test_bootstrap_hands_the_workspace_to_its_first_manager(empty_client):
    """The assignee pointer is what makes require_manager pass downstream."""
    _bootstrap(empty_client)
    conn = database.connect()
    try:
        row = conn.execute(
            "SELECT m.role, m.account_id IS NOT NULL AS linked"
            " FROM workspaces w JOIN members m ON m.id = w.assignee_member_id"
        ).fetchone()
    finally:
        conn.close()
    assert row is not None, "the workspace root has no assignee"
    assert row["role"] == "manager"
    assert row["linked"] == 1


def test_bootstrap_is_one_shot(empty_client):
    """It cannot be replayed to add a second owner."""
    assert _bootstrap(empty_client).status_code == 200
    second = _bootstrap(empty_client, login="intruder", name="Intruder")
    assert second.status_code == 409
    assert second.json()["code"] == "bootstrap_unavailable"
    assert _counts(empty_client)["accounts"] == 1


def test_bootstrap_rejects_a_short_password(empty_client):
    resp = _bootstrap(empty_client, password="short")
    assert resp.status_code == 422
    assert resp.json()["code"] == "password_too_short"
    assert _counts(empty_client)["accounts"] == 0


def test_an_empty_install_is_actually_usable(empty_client):
    """The whole point: after bootstrapping, a new owner can build a task.

    Tasks require a project and a story (wire v1.2), so the chain has to work
    end to end from nothing - that is what "0 projects/stories/tasks" means
    for someone installing this, not merely "the tables are empty".

    Payloads follow the StrictModel contracts: created_at/updated_at are
    required, Story carries no project link, and a task needs an assignee.
    """
    _bootstrap(empty_client)
    conn = database.connect()
    try:
        member_id = conn.execute("SELECT id FROM members LIMIT 1").fetchone()["id"]
    finally:
        conn.close()

    project = empty_client.post("/api/v1/projects", json={
        "id": "project-first", "name": "First project", "description": "",
        "status": "active", "progress": 0,
        "created_at": NOW, "updated_at": NOW,
    })
    assert project.status_code == 201, project.text

    story = empty_client.post("/api/v1/stories", json={
        "id": "story-first", "name": "First story", "description": "",
        "progress": 0, "created_at": NOW, "updated_at": NOW,
    })
    assert story.status_code == 201, story.text

    task = empty_client.post("/api/v1/tasks", json={
        "id": "task-first", "title": "First task", "description": "",
        "assignee_id": member_id, "project_id": "project-first",
        "story_id": "story-first", "status": "todo", "priority": "high",
        "due_date": "2026-12-31", "depends_on": [],
        "created_at": NOW, "updated_at": NOW, "status_changed_at": NOW,
    })
    assert task.status_code == 201, task.text

    counts = _counts(empty_client)
    assert (counts["projects"], counts["stories"], counts["tasks"]) == (1, 1, 1)


def _make_project(client, project_id):
    return client.post("/api/v1/projects", json={
        "id": project_id, "name": "Keep me", "description": "",
        "status": "active", "progress": 0,
        "created_at": NOW, "updated_at": NOW,
    })


def test_rerunning_migrations_does_not_disturb_a_bootstrapped_workspace(empty_client):
    """Migration 0016's guard: an established database keeps its content.

    A second ``run_migrations()`` is what an upgrade looks like. 0016 must not
    fire again (alembic tracks the revision), and even if it did the sessions
    guard would spare this database - it has a session by now.
    """
    _bootstrap(empty_client)
    assert _make_project(empty_client, "project-keep").status_code == 201
    before = _counts(empty_client)

    database.run_migrations()

    assert _counts(empty_client) == before
    assert before["projects"] == 1 and before["accounts"] == 1

