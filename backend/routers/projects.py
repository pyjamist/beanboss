"""Project endpoints - CRUD. Deleting a project with linked tasks is refused
(409): since wire v1.2 a task's project is required (NOT NULL, ON DELETE
RESTRICT), so the tasks must be moved elsewhere first. Empty projects delete
cleanly and the activity event records the deletion."""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, HTTPException

from backend import audit, authz
from backend.authz import Principal
from backend.observability import CodedHTTPException, integrity_code_detail


from backend import database, events
from schema.models import Project

router = APIRouter(prefix="/projects", tags=["projects"])


@router.get("", response_model=list[Project])
def list_projects():
    conn = database.connect()
    try:
        return database._list(conn, "projects")
    finally:
        conn.close()


@router.get("/{project_id}", response_model=Project)
def get_project(project_id: str):
    conn = database.connect()
    try:
        project = database.get_row(conn, "projects", project_id)
        if project is None:
            raise HTTPException(status_code=404, detail=f"Project '{project_id}' not found.")
        return project
    finally:
        conn.close()


@router.post("", response_model=Project, status_code=201)
def create_project(payload: Project, principal: Principal = Depends(authz.require_session)):
    authz.require_manager(principal)  # entity writes are Manager-only (§6)
    d = payload.model_dump()
    conn = database.connect()
    try:
        with conn:
            database.insert_row(conn, "projects", d)
            events.make_event(conn, "project_created", f"Project “{d['name']}” created",
                              entity_type="project", entity_id=d["id"], entity_label=d["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="project_created",
                workspace_id=principal.workspace_id, entity_type="project", entity_id=d["id"],
                changes=None,
            )
        return payload
    except sqlite3.IntegrityError as exc:
        code, detail = integrity_code_detail(exc)
        raise CodedHTTPException(409, code, detail) from None
    finally:
        conn.close()


@router.patch("/{project_id}", response_model=Project)
def update_project(
    project_id: str,
    payload: Project,
    principal: Principal = Depends(authz.require_session),
):
    authz.require_manager(principal)
    d = payload.model_dump()
    if d["id"] != project_id:
        raise HTTPException(status_code=400, detail="Body id does not match the project in the URL.")
    conn = database.connect()
    try:
        before = database.get_row(conn, "projects", project_id)
        if before is None:
            raise HTTPException(status_code=404, detail=f"Project '{project_id}' not found.")
        with conn:
            database.update_row(conn, "projects", project_id, d)
            events.make_event(conn, "project_updated", f"Project “{d['name']}” updated",
                              entity_type="project", entity_id=project_id, entity_label=d["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="project_updated",
                workspace_id=principal.workspace_id, entity_type="project", entity_id=project_id,
                changes=audit.diff_fields(before, database.get_row(conn, "projects", project_id)),
            )
        return payload
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Project '{project_id}' not found.") from None
    finally:
        conn.close()


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str, principal: Principal = Depends(authz.require_session)):
    authz.require_manager(principal)
    conn = database.connect()
    try:
        project = database.get_row(conn, "projects", project_id)
        if project is None:
            raise HTTPException(status_code=404, detail=f"Project '{project_id}' not found.")
        linked = database.count_tasks_for(conn, "project_id", project_id)
        if linked > 0:
            raise CodedHTTPException(
                409, "project_referenced",
                f"Cannot delete “{project['name']}” — move the {linked} "
                f"{'task' if linked == 1 else 'tasks'} it contains first.",
            )
        with conn:
            snapshot = audit.snapshot(project)  # before the delete: the only copy
            database.delete_row(conn, "projects", project_id)
            events.make_event(conn, "project_deleted", f"Project “{project['name']}” deleted",
                              entity_type="project", entity_id=project_id,
                              entity_label=project["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="project_deleted",
                workspace_id=principal.workspace_id, entity_type="project", entity_id=project_id,
                changes=snapshot,
            )
    finally:
        conn.close()
