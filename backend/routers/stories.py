"""Story endpoints - CRUD. Deleting a story with linked tasks is refused (409):
since wire v1.2 a task's story is required (NOT NULL, ON DELETE RESTRICT), so
the tasks must be moved elsewhere first. Empty stories delete cleanly."""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, HTTPException

from backend import audit, authz
from backend.authz import Principal
from backend.observability import CodedHTTPException, integrity_code_detail


from backend import database, events
from schema.models import Story

router = APIRouter(prefix="/stories", tags=["stories"])


@router.get("", response_model=list[Story])
def list_stories():
    conn = database.connect()
    try:
        return database._list(conn, "stories")
    finally:
        conn.close()


@router.get("/{story_id}", response_model=Story)
def get_story(story_id: str):
    conn = database.connect()
    try:
        story = database.get_row(conn, "stories", story_id)
        if story is None:
            raise HTTPException(status_code=404, detail=f"Story '{story_id}' not found.")
        return story
    finally:
        conn.close()


@router.post("", response_model=Story, status_code=201)
def create_story(payload: Story, principal: Principal = Depends(authz.require_session)):
    authz.require_manager(principal)  # entity writes are Manager-only (§6)
    d = payload.model_dump()
    conn = database.connect()
    try:
        with conn:
            database.insert_row(conn, "stories", d)
            events.make_event(conn, "story_created", f"Story “{d['name']}” created",
                              entity_type="story", entity_id=d["id"], entity_label=d["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="story_created",
                workspace_id=principal.workspace_id, entity_type="story",
                entity_id=d["id"],
                changes=None,
            )
        return payload
    except sqlite3.IntegrityError as exc:
        code, detail = integrity_code_detail(exc)
        raise CodedHTTPException(409, code, detail) from None
    finally:
        conn.close()


@router.patch("/{story_id}", response_model=Story)
def update_story(
    story_id: str,
    payload: Story,
    principal: Principal = Depends(authz.require_session),
):
    authz.require_manager(principal)
    d = payload.model_dump()
    if d["id"] != story_id:
        raise HTTPException(status_code=400, detail="Body id does not match the story in the URL.")
    conn = database.connect()
    try:
        before = database.get_row(conn, "stories", story_id)
        if before is None:
            raise HTTPException(status_code=404, detail=f"Story '{story_id}' not found.")
        with conn:
            database.update_row(conn, "stories", story_id, d)
            events.make_event(conn, "story_updated", f"Story “{d['name']}” updated",
                              entity_type="story", entity_id=story_id, entity_label=d["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="story_updated",
                workspace_id=principal.workspace_id, entity_type="story",
                entity_id=story_id,
                changes=audit.diff_fields(before, database.get_row(conn, "stories", story_id)),
            )
        return payload
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Story '{story_id}' not found.") from None
    finally:
        conn.close()


@router.delete("/{story_id}", status_code=204)
def delete_story(story_id: str, principal: Principal = Depends(authz.require_session)):
    authz.require_manager(principal)
    conn = database.connect()
    try:
        story = database.get_row(conn, "stories", story_id)
        if story is None:
            raise HTTPException(status_code=404, detail=f"Story '{story_id}' not found.")
        linked = database.count_tasks_for(conn, "story_id", story_id)
        if linked > 0:
            raise CodedHTTPException(
                409, "story_referenced",
                f"Cannot delete “{story['name']}” — move the {linked} "
                f"{'task' if linked == 1 else 'tasks'} it contains first.",
            )
        with conn:
            snapshot = audit.snapshot(story)  # before the delete: the only copy
            database.delete_row(conn, "stories", story_id)
            events.make_event(conn, "story_deleted", f"Story “{story['name']}” deleted",
                              entity_type="story", entity_id=story_id, entity_label=story["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="story_deleted",
                workspace_id=principal.workspace_id, entity_type="story",
                entity_id=story_id,
                changes=snapshot,
            )
    finally:
        conn.close()
