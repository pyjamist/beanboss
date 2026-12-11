"""API tests for GET /workspace.

Covers the atomic-snapshot guarantee: the document must be read in a single
consistent snapshot so a concurrent commit (e.g. a real-time burst creating
a task while another client resyncs) can never assemble a document whose
activities reference a task the document's own tasks list lacks - the wire
cross-reference validation would reject such a document with a 500.

Run: python3 -m pytest backend/tests -q
"""
from __future__ import annotations

from backend import database, events

NOW = "2026-01-01T00:00:00Z"


def seed(client):
    resp = client.post("/api/v1/teams", json={
        "id": "team-a", "name": "Core", "description": "",
        "created_at": NOW, "updated_at": NOW})
    assert resp.status_code == 201, resp.text
    resp = client.post("/api/v1/members", json={
        "id": "member-a", "name": "Maya Chen", "team_ids": ["team-a"],
        "role": "developer", "account_id": None,
        "created_at": NOW, "updated_at": NOW})
    assert resp.status_code == 201, resp.text
    # Required links (wire v1.2): the seeded task belongs to a real
    # project/story, created here through the public endpoints.
    resp = client.post("/api/v1/projects", json={
        "id": "project-a", "name": "App", "description": "", "status": "active",
        "progress": 0, "created_at": NOW, "updated_at": NOW})
    assert resp.status_code == 201, resp.text
    resp = client.post("/api/v1/stories", json={
        "id": "story-a", "name": "Enablements", "description": "", "progress": 0,
        "created_at": NOW, "updated_at": NOW})
    assert resp.status_code == 201, resp.text
    resp = client.post("/api/v1/tasks", json={
        "id": "task-a", "title": "First", "description": "", "assignee_id": "member-a",
        "project_id": "project-a", "story_id": "story-a", "status": "todo", "priority": "high",
        "due_date": "2026-02-01", "depends_on": [], "label_ids": [],
        "created_at": NOW, "updated_at": NOW, "status_changed_at": NOW})
    assert resp.status_code == 201, resp.text


def test_workspace_document_reads_one_snapshot(client, monkeypatch):
    """A commit that lands mid-document must be invisible to the whole read.

    The patched list_activities simulates a concurrent writer committing a
    new task (plus its task_created activity) between the document's tasks
    read and its activities read. With an atomic snapshot the document is
    the pre-commit state end to end (the race is absent from it); with
    separate autocommit reads the post-commit activities read would surface
    the race's activity and the wire validation would 500.
    """
    seed(client)

    real_list_activities = database.list_activities
    raced = {"done": False}

    def racing_list_activities(conn, limit=database.MAX_ACTIVITY_EVENTS):
        assert not raced["done"], "the document read list_activities twice"
        raced["done"] = True
        c2 = database.connect()
        try:
            with c2:
                c2.execute(
                    "INSERT INTO tasks (id, title, description, assignee_id, workspace_id, "
                    "project_id, story_id, parent_id, status, priority, due_date, created_at, "
                    "updated_at, status_changed_at) "
                    "VALUES ('task-race', 'Snapshot race', '', 'member-a', 'workspace-beanboss', "
                    "'project-a', 'story-a', "
                    "NULL, 'todo', 'low', '2026-02-01', ?, ?, ?)",
                    (NOW, NOW, NOW),
                )
                events.make_event(c2, "task_created", "Task “Snapshot race” created",
                                  entity_type="task", entity_id="task-race",
                                  entity_label="Snapshot race")
        finally:
            c2.close()
        return real_list_activities(conn, limit)

    monkeypatch.setattr(database, "list_activities", racing_list_activities)
    resp = client.get("/api/v1/workspace")
    assert resp.status_code == 200, resp.text
    doc = resp.json()
    task_ids = {t["id"] for t in doc["tasks"]}
    for ev in doc["activities"]:
        if ev["entity_type"] == "task" and ev["type"] != "task_deleted" and ev["entity_id"]:
            assert ev["entity_id"] in task_ids, f"dangling activity reference: {ev}"


def test_workspace_document_is_valid_after_plain_concurrent_create(client):
    """The un-mocked happy path: creates around a workspace read keep it 200."""
    seed(client)
    created = client.post("/api/v1/tasks", json={
        "id": "task-b", "title": "Second", "description": "", "assignee_id": "member-a",
        "project_id": "project-a", "story_id": "story-a", "status": "todo", "priority": "low",
        "due_date": "2026-02-02", "depends_on": [], "label_ids": [],
        "created_at": NOW, "updated_at": NOW, "status_changed_at": NOW})
    assert created.status_code == 201, created.text
    resp = client.get("/api/v1/workspace")
    assert resp.status_code == 200, resp.text
    assert {t["id"] for t in resp.json()["tasks"]} == {"task-a", "task-b"}
