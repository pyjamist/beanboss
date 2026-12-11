"""API tests for the labels endpoint and task<->label links (wire v1.1).

Covers: label CRUD (create-on-the-fly, 409 duplicate name/id, 404s),
delete-cascades-the-links, task create/update with label_ids (unknown id ->
422 unknown_reference, matching the member/project/story taxonomy), the
workspace export including labels, and the v1.1 additive guarantee that
pre-existing tasks read back with empty label_ids.

Run: python3 -m pytest backend/tests -q
"""
from __future__ import annotations

NOW = "2026-01-01T00:00:00Z"


def team(id="team-a", name="Core", created=NOW):
    return {"id": id, "name": name, "description": "", "created_at": created, "updated_at": created}


def member(id="member-a", name="Maya Chen", team_ids=None, created=NOW,
           role="developer", account_id=None):
    # Wire v1.4 Member: team_ids is the many-to-many membership (D6), role is
    # the per-workspace privilege, account_id the optional login link.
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
    return {
        "id": id, "name": name, "description": "", "progress": 0,
        "created_at": created, "updated_at": created,
    }


def label(id="label-bug", name="Bug", color="#f76808"):
    return {"id": id, "name": name, "color": color}


def task(id="task-a", title="First", assignee_id="member-a", project_id="project-a",
         story_id="story-a", status="todo", label_ids=None, created=NOW):
    return {
        "id": id, "title": title, "description": "", "assignee_id": assignee_id,
        # Required links (wire v1.2): the defaults point at the seeded
        # project/story, so ordinary task creation stays one call.
        "project_id": project_id, "story_id": story_id, "status": status,
        "priority": "high", "due_date": "2026-02-01", "depends_on": [],
        "label_ids": label_ids or [],
        "created_at": created, "updated_at": created,
        # Server-owned; the service derives the value and ignores the echo.
        "status_changed_at": created,
    }


def seed(client):
    for path, body in (
        ("/api/v1/teams", team()),
        ("/api/v1/members", member()),
        ("/api/v1/projects", project()),
        ("/api/v1/stories", story()),
    ):
        resp = client.post(path, json=body)
        assert resp.status_code == 201, f"{path}: {resp.status_code} {resp.text}"


def seed_labels(client, *labels):
    for lb in labels:
        resp = client.post("/api/v1/labels", json=lb)
        assert resp.status_code == 201, f"labels: {resp.status_code} {resp.text}"
    return list(labels)


# --- label CRUD ---------------------------------------------------------------

def test_label_crud(client):
    seed(client)
    seed_labels(client, label(), label("label-polish", "Polish", "#8e4ec6"))
    got = client.get("/api/v1/labels")
    assert got.status_code == 200
    # Alphabetical order (the picker's display order).
    assert [l["name"] for l in got.json()] == ["Bug", "Polish"]
    one = client.get("/api/v1/labels/label-bug")
    assert one.status_code == 200
    assert one.json() == label()
    assert set(one.json()) == {"id", "name", "color"}  # no timestamps


def test_label_duplicate_name_409_case_insensitive(client):
    seed(client)
    seed_labels(client, label())
    resp = client.post("/api/v1/labels", json=label("label-x", "bug", "#0068c1"))
    assert resp.status_code == 409
    assert resp.json()["code"] == "duplicate_name"


def test_label_duplicate_id_409(client):
    seed(client)
    seed_labels(client, label())
    resp = client.post("/api/v1/labels", json=label("label-bug", "Other", "#0068c1"))
    assert resp.status_code == 409
    assert resp.json()["code"] == "duplicate_id"


def test_label_bad_color_422(client):
    seed(client)
    resp = client.post("/api/v1/labels", json=label("label-x", "X", "red"))
    assert resp.status_code == 422


def test_label_unknown_404(client):
    seed(client)
    assert client.get("/api/v1/labels/label-nope").status_code == 404
    assert client.delete("/api/v1/labels/label-nope").status_code == 404


# --- task <-> label links ------------------------------------------------------

def test_task_with_labels_roundtrip(client):
    seed(client)
    seed_labels(client, label(), label("label-polish", "Polish", "#8e4ec6"))
    resp = client.post("/api/v1/tasks", json=task(label_ids=["label-bug", "label-polish"]))
    assert resp.status_code == 201
    assert resp.json()["label_ids"] == ["label-bug", "label-polish"]
    # A later PATCH (full-entity update) can replace the link set.
    resp = client.patch("/api/v1/tasks/task-a", json=task(label_ids=["label-polish"]))
    assert resp.status_code == 200
    assert resp.json()["label_ids"] == ["label-polish"]
    # ... and clearing it.
    resp = client.patch("/api/v1/tasks/task-a", json=task(label_ids=[]))
    assert resp.json()["label_ids"] == []


def test_task_unknown_label_422(client):
    seed(client)
    resp = client.post("/api/v1/tasks", json=task(label_ids=["label-ghost"]))
    assert resp.status_code == 422
    assert resp.json()["code"] == "unknown_reference"
    assert client.get("/api/v1/tasks/task-a").status_code == 404  # not created
    # Same rule on update.
    client.post("/api/v1/tasks", json=task())
    resp = client.patch("/api/v1/tasks/task-a", json=task(label_ids=["label-ghost"]))
    assert resp.status_code == 422
    assert resp.json()["code"] == "unknown_reference"


def test_label_delete_unlinks_tasks(client):
    seed(client)
    seed_labels(client, label())
    client.post("/api/v1/tasks", json=task(label_ids=["label-bug"]))
    assert client.delete("/api/v1/labels/label-bug").status_code == 204
    got = client.get("/api/v1/tasks/task-a")
    assert got.status_code == 200  # the task keeps existing
    assert got.json()["label_ids"] == []


def test_task_delete_drops_label_links(client):
    seed(client)
    seed_labels(client, label())
    client.post("/api/v1/tasks", json=task(label_ids=["label-bug"]))
    assert client.delete("/api/v1/tasks/task-a").status_code == 204
    assert client.get("/api/v1/labels/label-bug").status_code == 200  # label survives


# --- export + additive guarantee ----------------------------------------------

def test_workspace_export_includes_labels(client):
    seed(client)
    seed_labels(client, label())
    client.post("/api/v1/tasks", json=task(label_ids=["label-bug"]))
    doc = client.get("/api/v1/workspace").json()
    assert [l["name"] for l in doc["labels"]] == ["Bug"]
    assert doc["tasks"][0]["label_ids"] == ["label-bug"]
    assert doc["schema_version"] == "1.4"


def test_preexisting_tasks_read_empty_label_ids(client):
    """AC4: the additive bump never invents data - tasks created without
    labels (or by a v1.0 client that omits label_ids) read back [] and stay
    valid through a full-entity PATCH."""
    seed(client)
    body = task()
    del body["label_ids"]  # a v1.0-shaped payload
    assert client.post("/api/v1/tasks", json=body).status_code == 201
    assert client.get("/api/v1/tasks/task-a").json()["label_ids"] == []
    current = client.get("/api/v1/tasks/task-a").json()
    assert client.patch("/api/v1/tasks/task-a", json=current).status_code == 200
