"""Constraint-class probe matrix (E21.2, task-a7fe36b3).

Every IntegrityError catch-all in the service routes through
``observability.integrity_code_detail``; this file pins the mapping end to
end. Each class is probed at the level where it is reachable through the
public API:

- ``duplicate_id``       409 - UNIQUE violation (client-generated id clash).
- ``dependency_cycle``   409 - the no-cycle trigger (also what a
                          self-dependency reads as: the trigger fires before
                          the self-dependency CHECK - the shadow is pinned
                          below, the CHECK class at classifier level).
- ``task_cycle``         409 - sub-task (parent) cycle, pre-validated.
- ``self_parent``        422 - pre-validated as a client bug.
- ``unknown_reference``  422 - pre-validated as a client bug (the DDL's
                          FOREIGN KEY arm is defense-in-depth and shadowed;
                          pinned at classifier level).
- ``task_blocked``       409 - business rule; the message the UI shows
                          verbatim, so it is pinned byte for byte.

Run: python3 -m pytest backend/tests -q
"""
from __future__ import annotations

import sqlite3

from backend import observability

from test_api import seed, task, team


def _body(resp) -> dict:
    return resp.json()


# --- one probe per constraint class, at its reachable level ---------------


def test_probe_duplicate_id(client):
    seed(client)
    resp = client.post("/api/v1/teams", json=team())
    assert resp.status_code == 409
    assert _body(resp)["code"] == "duplicate_id"


def test_probe_dependency_cycle(client):
    seed(client)  # task-a exists
    assert client.post("/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-a"])).status_code == 201
    resp = client.patch("/api/v1/tasks/task-a", json=task(title="First", depends_on=["task-b"]))
    assert resp.status_code == 409
    assert _body(resp)["code"] == "dependency_cycle"


def test_probe_task_cycle(client):
    seed(client)
    assert client.post("/api/v1/tasks", json=task(id="task-b", title="B")).status_code == 201
    assert client.patch("/api/v1/tasks/task-b", json={**task(id="task-b", title="B"), "parent_id": "task-a"}).status_code == 200
    resp = client.patch("/api/v1/tasks/task-a", json={**task(title="First"), "parent_id": "task-b"})
    assert resp.status_code == 409
    assert _body(resp)["code"] == "task_cycle"
    assert _body(resp)["detail"] == "The change would create a sub-task cycle."


def test_probe_self_parent(client):
    seed(client)
    resp = client.patch("/api/v1/tasks/task-a", json={**task(title="First"), "parent_id": "task-a"})
    assert resp.status_code == 422
    assert _body(resp)["code"] == "self_parent"


def test_probe_unknown_reference(client):
    seed(client)
    resp = client.patch("/api/v1/tasks/task-a", json=task(title="First", project_id="project-nope"))
    assert resp.status_code == 422
    assert _body(resp)["code"] == "unknown_reference"
    assert "project_id references unknown project id" in _body(resp)["detail"]


def test_probe_task_blocked_message_byte_for_byte(client):
    seed(client)
    assert client.post("/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-a"])).status_code == 201
    resp = client.patch(
        "/api/v1/tasks/task-b",
        json=task(id="task-b", title="B", status="done", depends_on=["task-a"]),
    )
    assert resp.status_code == 409
    assert _body(resp)["code"] == "task_blocked"
    assert _body(resp)["detail"] == (
        "\u201cB\u201d is blocked \u2014 finish its prerequisites (First) before marking it Done."
    )


def test_probe_self_dependency_reads_as_cycle(client):
    """Shadow pin: a self-dependency is a 1-node cycle - the no-cycle trigger
    fires before the self-dependency CHECK, so the API reads dependency_cycle.
    The CHECK class itself is pinned at classifier level below."""
    seed(client)
    resp = client.patch("/api/v1/tasks/task-a", json=task(title="First", depends_on=["task-a"]))
    assert resp.status_code == 409
    assert _body(resp)["code"] == "dependency_cycle"


# --- the classifier itself: every class, incl. the shadowed ones -----------


def _classify(text: str) -> tuple[str, str]:
    return observability.integrity_code_detail(sqlite3.IntegrityError(text))


def test_classifier_parent_cycle_and_own_parent():
    assert _classify("sub-task parent cycle detected")[0] == "task_cycle"
    assert _classify("a task cannot be its own parent")[0] == "self_parent"


def test_classifier_generic_cycle_before_self_dependency_check():
    assert _classify("dependency cycle detected")[0] == "dependency_cycle"
    # The DDL's self-dependency CHECK text (shadowed at the API level).
    code, detail = _classify("CHECK constraint failed: task_id <> depends_on_id")
    assert code == "self_dependency"
    assert detail == "A task cannot depend on itself."


def test_classifier_unique_and_foreign_key():
    assert _classify("UNIQUE constraint failed: teams.id")[0] == "duplicate_id"
    assert _classify("FOREIGN KEY constraint failed")[0] == "unknown_reference"


def test_classifier_fallback_is_constraint_violated():
    code, detail = _classify("some unrecognised constraint text")
    assert code == "constraint_violated"
    assert detail == "A database constraint was violated."
