"""Task endpoints - CRUD plus the task business rules.

Rules enforced here (the service layer owns them):
- assignee / project / story / dependency references must exist (422); the
  assignee is optional (wire v1.4, D5 - null means Unassigned).
- The dependency graph stays acyclic and self-dependency-free: the DDL
  trigger/CHECK raises IntegrityError, surfaced as 409.
- A task cannot be marked done while a prerequisite is not done (409), the
  same rule the form enforces for UX.
- Activity events and project/story progress sync happen in the same
  transaction as the mutation.

Authorization (task E39.6; docs/auth/DESIGN.md §6): creating a task is open
to every signed-in role (any assignee); editing one is Manager-any /
Developer-own-tasks-only (an Unassigned task is Manager-only - no one "is"
the assignee); deleting is Manager-only. Every mutation writes its audit row
in the same transaction (docs/auth/AUDIT.md §3).
"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Query

from backend import audit, authz, database, events, progress
from backend.authz import Principal
from backend.observability import CodedHTTPException, integrity_code_detail
from schema.models import Task

router = APIRouter(prefix="/tasks", tags=["tasks"])

_SINGULAR = {"members": "member", "projects": "project", "stories": "story", "tasks": "task", "labels": "label"}


def _require_ref(conn: sqlite3.Connection, table: str, ref: str | None, field: str) -> None:
    """Unknown foreign references are a client bug, not a conflict: 422."""
    if ref is None or ref == "":
        return
    if conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (ref,)).fetchone() is None:
        raise CodedHTTPException(422, "unknown_reference", f"{field} references unknown {_SINGULAR[table]} id '{ref}'.")


def _check_task_refs(conn: sqlite3.Connection, d: dict) -> None:
    # The assignee is OPTIONAL (wire v1.4, D5): _require_ref skips None, so
    # Unassigned tasks pass; a dangling member id is a 422.
    _require_ref(conn, "members", d.get("assignee_id"), "assignee_id")
    _require_ref(conn, "projects", d.get("project_id"), "project_id")
    _require_ref(conn, "stories", d.get("story_id"), "story_id")
    for dep in d.get("depends_on", []):
        # A self-reference is trivially "known" at check time; the DDL's
        # self-dependency CHECK rejects it with a 409, consistently on both
        # create and update.
        if dep == d.get("id"):
            continue
        _require_ref(conn, "tasks", dep, "depends_on")
    for label_id in d.get("label_ids", []):
        _require_ref(conn, "labels", label_id, "label_ids")
    parent = d.get("parent_id")
    if parent is not None:
        if parent == d.get("id"):
            raise CodedHTTPException(422, "self_parent", "A task cannot be its own parent.")
        _require_ref(conn, "tasks", parent, "parent_id")
        # A cycle is created exactly when the task is reachable by walking up the
        # parent links from the proposed parent. On create the new task is not yet
        # an ancestor of anything (a no-op); on update it reads the current tree.
        cur = parent
        seen: set[str] = set()
        while cur is not None and cur not in seen:
            if cur == d.get("id"):
                raise CodedHTTPException(409, "task_cycle", "The change would create a sub-task cycle.")
            seen.add(cur)
            row = conn.execute("SELECT parent_id FROM tasks WHERE id = ?", (cur,)).fetchone()
            cur = row["parent_id"] if row is not None else None


def _blocked_by(conn: sqlite3.Connection, d: dict) -> list[str]:
    """Titles of prerequisites that are not Done (empty list when unblocked)."""
    if d.get("status") != "done":
        return []
    blocked = []
    for dep in d.get("depends_on", []):
        row = conn.execute("SELECT title, status FROM tasks WHERE id = ?", (dep,)).fetchone()
        if row is not None and row["status"] != "done":
            blocked.append(row["title"])
    return blocked


@router.get("", response_model=list[Task])
def list_tasks(
    project_id: str | None = Query(default=None),
    assignee_id: str | None = Query(default=None),
    story_id: str | None = Query(default=None),
    status: str | None = Query(default=None),
    search: str | None = Query(default=None),
):
    conn = database.connect()
    try:
        return database.list_tasks(
            conn,
            project_id=project_id,
            assignee_id=assignee_id,
            story_id=story_id,
            status=status,
            search=search,
        )
    finally:
        conn.close()


@router.get("/{task_id}", response_model=Task)
def get_task(task_id: str):
    conn = database.connect()
    try:
        task = database.get_task(conn, task_id)
        if task is None:
            raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found.")
        return task
    finally:
        conn.close()


@router.post("", response_model=Task, status_code=201)
def create_task(payload: Task, principal: Principal = Depends(authz.require_session)):
    # Creating is open to both roles (DESIGN.md §6: "Create task / sub-task
    # (any assignee) | ✓ | ✓") - the session requirement is the app-wide
    # dependency; no role gate here.
    d = payload.model_dump(mode="json")
    conn = database.connect()
    try:
        with conn:
            _check_task_refs(conn, d)
            database.insert_task(conn, d)
            events.make_event(conn, "task_created", f"Task “{d['title']}” created",
                              entity_type="task", entity_id=d["id"], entity_label=d["title"])
            progress.sync_project_progress(conn)
            progress.sync_story_progress(conn)
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="task_created",
                workspace_id=principal.workspace_id, entity_type="task", entity_id=d["id"],
                changes=None,  # AUDIT.md §2: the row is the record
            )
        # Server truth (E38.1): answer with the stored row, never the client
        # echo - server-owned fields carry whatever the service recorded, so
        # the client's instant apply cannot paint a stale value even for the
        # moment before the full snapshot lands.
        return database.get_task(conn, d["id"])
    except sqlite3.IntegrityError as exc:
        code, detail = integrity_code_detail(exc)
        raise CodedHTTPException(409, code, detail) from None
    finally:
        conn.close()


@router.patch("/{task_id}", response_model=Task)
def update_task(
    task_id: str,
    payload: Task,
    principal: Principal = Depends(authz.require_session),
):
    d = payload.model_dump(mode="json")
    if d["id"] != task_id:
        raise HTTPException(status_code=400, detail="Body id does not match the task in the URL.")
    conn = database.connect()
    try:
        existing = database.get_task(conn, task_id)
        if existing is None:
            raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found.")
        # The ACL reads the STORED assignee, never the payload's: reassigning
        # a task to yourself is not a way in (and an Unassigned task is
        # Manager-only - DESIGN.md §6).
        authz.require_task_write(principal, existing)
        blocked = _blocked_by(conn, d)
        if blocked:
            raise CodedHTTPException(
                409, "task_blocked",
                f"“{d['title']}” is blocked — finish its prerequisites "
                f"({', '.join(blocked)}) before marking it Done.",
            )
        with conn:
            _check_task_refs(conn, d)
            database.update_task(conn, task_id, d)
            if d["status"] != existing["status"]:
                events.make_event(
                    conn, "task_status_changed",
                    events.status_change_message(d["title"], d["status"]),
                    entity_type="task", entity_id=d["id"], entity_label=d["title"],
                )
            else:
                events.make_event(conn, "task_updated", f"Task “{d['title']}” updated",
                                  entity_type="task", entity_id=d["id"], entity_label=d["title"])
            progress.sync_project_progress(conn)
            progress.sync_story_progress(conn)
            # The audit diff is stored-before vs stored-after (the database's
            # own view), so service-stamped bookkeeping never reads as an
            # actor change - AUDIT.md §2.
            stored = database.get_task(conn, task_id)
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="task_updated",
                workspace_id=principal.workspace_id, entity_type="task", entity_id=task_id,
                changes=audit.diff_fields(existing, stored),
            )
        # Server truth (E38.1): answer with the stored row, never the client
        # echo - the server re-stamps status_changed_at on a status change, and
        # the response must carry that (the client's instant apply would
        # otherwise paint the stale echoed value until the full snapshot lands).
        return stored
    except sqlite3.IntegrityError as exc:
        code, detail = integrity_code_detail(exc)
        raise CodedHTTPException(409, code, detail) from None
    finally:
        conn.close()


@router.delete("/{task_id}", status_code=204)
def delete_task(task_id: str, principal: Principal = Depends(authz.require_session)):
    # Deleting a task is Manager-only (DESIGN.md §6: "Delete task | ✓ | ✗
    # always") - checked before anything is read or written.
    authz.require_manager(principal)
    conn = database.connect()
    try:
        existing = database.get_task(conn, task_id)
        if existing is None:
            raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found.")
        with conn:
            snapshot = audit.snapshot(existing)  # before the delete: the only copy
            database.delete_task(conn, task_id)
            events.make_event(conn, "task_deleted", f"Task “{existing['title']}” deleted",
                              entity_type="task", entity_id=task_id,
                              entity_label=existing["title"])
            progress.sync_project_progress(conn)
            progress.sync_story_progress(conn)
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="task_deleted",
                workspace_id=principal.workspace_id, entity_type="task", entity_id=task_id,
                changes=snapshot,
            )
    finally:
        conn.close()

