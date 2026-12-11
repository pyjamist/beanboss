"""API tests for the comment + reaction endpoints (wire v1.1).

Covers: comment create (task_commented activity event, 404 unknown task,
422 task/URL mismatch, 422 unknown author, 409 duplicate id, nullable
author), comment edit (404 / mismatch / unknown author), comment delete
(204 + reactions cascade, 404), reaction toggle (create / remove semantics,
server-stamped id + clock, 422 unknown emoji / unknown member, 404 unknown
comment), reaction delete (204, 404 incl. comment mismatch), task delete
cascading its comments, and the workspace export including both
collections.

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


def task(id="task-a", title="First", assignee_id="member-a", project_id="project-a",
         story_id="story-a", status="todo", created=NOW):
    return {
        "id": id, "title": title, "description": "", "assignee_id": assignee_id,
        # Required links (wire v1.2): the defaults point at the seeded
        # project/story, so ordinary task creation stays one call.
        "project_id": project_id, "story_id": story_id, "status": status,
        "priority": "high", "due_date": "2026-02-01", "depends_on": [],
        "label_ids": [], "created_at": created, "updated_at": created,
        "status_changed_at": created,
    }


def comment(
    id="comment-a",
    task_id="task-a",
    author_id="member-a",
    body="Looks good.",
    created=NOW,
    updated=None,
):
    return {
        "id": id, "task_id": task_id, "author_id": author_id, "body": body,
        "created_at": created, "updated_at": updated or created,
    }


def seed(client, *members):
    for body in (team(), member(), project(), story(), *members):
        bid = body["id"]
        path = (
            "/api/v1/teams" if bid.startswith("team-")
            else "/api/v1/members" if bid.startswith("member-")
            else "/api/v1/projects" if bid.startswith("project-")
            else "/api/v1/stories"
        )
        resp = client.post(path, json=body)
        assert resp.status_code == 201, f"{path}: {resp.status_code} {resp.text}"


def seed_task(client, id="task-a", **kwargs):
    resp = client.post("/api/v1/tasks", json=task(id, **kwargs))
    assert resp.status_code == 201, f"task: {resp.status_code} {resp.text}"
    return resp.json()


# --- comment create ---------------------------------------------------------

def test_comment_create_201_and_activity(client):
    seed(client)
    seed_task(client)
    body = comment()
    resp = client.post("/api/v1/tasks/task-a/comments", json=body)
    assert resp.status_code == 201, resp.text
    assert resp.json() == body
    events = client.get("/api/v1/activities").json()
    commented = [e for e in events if e["type"] == "task_commented"]
    assert len(commented) == 1
    assert commented[0]["entity_type"] == "task"
    assert commented[0]["entity_id"] == "task-a"
    listed = client.get("/api/v1/comments").json()
    assert [c["id"] for c in listed] == ["comment-a"]


def test_comment_create_unknown_task_404(client):
    seed(client)
    # The body's task_id must match the URL (mismatch is 422, checked first).
    resp = client.post("/api/v1/tasks/task-nope/comments", json=comment(task_id="task-nope"))
    assert resp.status_code == 404


def test_comment_create_task_mismatch_422(client):
    seed(client)
    seed_task(client)
    resp = client.post("/api/v1/tasks/task-b/comments", json=comment(task_id="task-a"))
    assert resp.status_code == 422
    assert resp.json()["code"] == "mismatch"


def test_comment_create_unknown_author_422(client):
    seed(client)
    seed_task(client)
    resp = client.post("/api/v1/tasks/task-a/comments", json=comment(author_id="member-nope"))
    assert resp.status_code == 422
    assert resp.json()["code"] == "unknown_author"


def test_comment_create_null_author_allowed(client):
    seed(client)
    seed_task(client)
    resp = client.post("/api/v1/tasks/task-a/comments", json=comment(author_id=None))
    assert resp.status_code == 201
    assert client.get("/api/v1/comments").json()[0]["author_id"] is None


def test_comment_create_duplicate_id_409(client):
    seed(client)
    seed_task(client)
    body = comment()
    assert client.post("/api/v1/tasks/task-a/comments", json=body).status_code == 201
    resp = client.post("/api/v1/tasks/task-a/comments", json=body)
    assert resp.status_code == 409
    assert resp.json()["code"] == "duplicate_id"


# --- comment edit -----------------------------------------------------------

def test_comment_edit(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    updated = comment(body="Updated text.", updated="2026-01-02T00:00:00Z")
    resp = client.patch("/api/v1/comments/comment-a", json=updated)
    assert resp.status_code == 200, resp.text
    assert resp.json() == updated
    got = client.get("/api/v1/comments").json()[0]
    assert got["body"] == "Updated text."


def test_comment_edit_unknown_404(client):
    seed(client)
    # The body's id must match the URL (mismatch is 422, checked first).
    resp = client.patch("/api/v1/comments/comment-nope", json=comment(id="comment-nope"))
    assert resp.status_code == 404


def test_comment_edit_mismatch_422(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    resp = client.patch("/api/v1/comments/comment-other", json=comment())
    assert resp.status_code == 422
    assert resp.json()["code"] == "mismatch"


def test_comment_edit_unknown_author_422(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    resp = client.patch(
        "/api/v1/comments/comment-a", json=comment(author_id="member-nope")
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "unknown_author"


# --- comment delete ---------------------------------------------------------

def test_comment_delete_cascades_reactions(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    resp = client.post(
        "/api/v1/comments/comment-a/reactions", json={"author_id": "member-a", "emoji": "\U0001F44D"}
    )
    assert resp.status_code == 200
    assert client.delete("/api/v1/comments/comment-a").status_code == 204
    assert client.get("/api/v1/comments").json() == []
    assert client.get("/api/v1/workspace").json()["comment_reactions"] == []


def test_comment_delete_unknown_404(client):
    seed(client)
    assert client.delete("/api/v1/comments/comment-nope").status_code == 404


# --- reactions ----------------------------------------------------------------

def test_reaction_toggle_create_then_remove(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    body = {"author_id": "member-a", "emoji": "\U0001F44D"}
    first = client.post("/api/v1/comments/comment-a/reactions", json=body).json()
    assert first["created"] is True
    assert first["reaction"]["id"].startswith("reaction-")
    assert first["reaction"]["comment_id"] == "comment-a"
    assert first["reaction"]["author_id"] == "member-a"
    assert first["reaction"]["emoji"] == "\U0001F44D"
    assert first["reaction"]["created_at"]  # service-stamped, non-empty
    second = client.post("/api/v1/comments/comment-a/reactions", json=body).json()
    assert second["created"] is False
    assert second["reaction"] is None
    assert client.get("/api/v1/workspace").json()["comment_reactions"] == []


def test_reaction_same_emoji_two_members(client):
    seed(client, member("member-b", "Sam Rivera"))
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    client.post(
        "/api/v1/comments/comment-a/reactions", json={"author_id": "member-a", "emoji": "\U0001F44D"}
    )
    resp = client.post(
        "/api/v1/comments/comment-a/reactions", json={"author_id": "member-b", "emoji": "\U0001F44D"}
    )
    assert resp.status_code == 200
    assert resp.json()["created"] is True
    assert len(client.get("/api/v1/workspace").json()["comment_reactions"]) == 2


def test_reaction_unknown_emoji_422(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    resp = client.post(
        "/api/v1/comments/comment-a/reactions", json={"author_id": "member-a", "emoji": "\U0001F680"}
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "unknown_emoji"


def test_reaction_unknown_member_422(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    resp = client.post(
        "/api/v1/comments/comment-a/reactions", json={"author_id": "member-nope", "emoji": "\U0001F44D"}
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "unknown_member"


def test_reaction_unknown_comment_404(client):
    seed(client)
    seed_task(client)
    resp = client.post(
        "/api/v1/comments/comment-nope/reactions", json={"author_id": "member-a", "emoji": "\U0001F44D"}
    )
    assert resp.status_code == 404


def test_reaction_delete_204(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    created = client.post(
        "/api/v1/comments/comment-a/reactions", json={"author_id": "member-a", "emoji": "\U0001F44D"}
    ).json()
    rid = created["reaction"]["id"]
    assert client.delete(f"/api/v1/comments/comment-a/reactions/{rid}").status_code == 204
    assert client.get("/api/v1/workspace").json()["comment_reactions"] == []


def test_reaction_delete_unknown_404(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    assert client.delete(
        "/api/v1/comments/comment-a/reactions/reaction-nope"
    ).status_code == 404


def test_reaction_delete_comment_mismatch_404(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    created = client.post(
        "/api/v1/comments/comment-a/reactions", json={"author_id": "member-a", "emoji": "\U0001F44D"}
    ).json()
    rid = created["reaction"]["id"]
    # The reaction belongs to comment-a; the URL says comment-b -> 404.
    resp = client.delete(f"/api/v1/comments/comment-b/reactions/{rid}")
    assert resp.status_code == 404


# --- cascade + workspace export ----------------------------------------------

def test_task_delete_cascades_comments(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    client.post(
        "/api/v1/comments/comment-a/reactions", json={"author_id": "member-a", "emoji": "\U0001F44D"}
    )
    assert client.delete("/api/v1/tasks/task-a").status_code == 204
    ws = client.get("/api/v1/workspace").json()
    assert ws["task_comments"] == []
    assert ws["comment_reactions"] == []


def test_workspace_export_includes_comments(client):
    seed(client)
    seed_task(client)
    client.post("/api/v1/tasks/task-a/comments", json=comment())
    client.post(
        "/api/v1/comments/comment-a/reactions", json={"author_id": "member-a", "emoji": "\U0001F389"}
    )
    ws = client.get("/api/v1/workspace").json()
    assert ws["task_comments"] == [comment()]
    reaction = ws["comment_reactions"][0]
    assert reaction["comment_id"] == "comment-a"
    assert reaction["author_id"] == "member-a"
    assert reaction["emoji"] == "\U0001F389"
    assert reaction["id"].startswith("reaction-")

