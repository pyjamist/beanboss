"""Comment + reaction endpoints (wire v1.1).

POST   /tasks/{task_id}/comments                  - create (task_commented
                                                    activity event)
PATCH  /comments/{comment_id}                     - edit body/author
DELETE /comments/{comment_id}                     - delete (cascades
                                                    reactions)
POST   /comments/{comment_id}/reactions           - toggle {author_id,
                                                    emoji}; reaction id +
                                                    timestamp are
                                                    service-owned
DELETE /comments/{comment_id}/reactions/{reaction_id}

Comments use the client-supplied full document (the task-create pattern);
the service validates the task/author references and owns the activity
event. Reactions are server-stamped (id + service clock) because a toggle
has no meaningful client timestamp. One transaction per write; the SSE
broadcast is the standard post-mutation middleware.

Authorization (task E39.6; docs/auth/DESIGN.md §6): posting a comment and
toggling a reaction are open to every signed-in role; changing or deleting a
comment is Manager-any / Developer-own-only, and removing a reaction follows
the same ownership rule (a Manager may clean up) - the matrix is explicit
about comment deletion and silent about reaction deletion, so the comment
rule is the closest analogue (flagged for the doc sync, E39.8).

Every mutation is audited in its own transaction (AUDIT.md §3):
``comment_created`` / ``comment_updated`` / ``comment_deleted`` /
``reaction_added`` / ``reaction_removed``.
"""
from __future__ import annotations

import sqlite3
import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from backend import audit, authz, database, events
from backend.authz import Principal
from backend.observability import CodedHTTPException, integrity_code_detail
from schema.models import REACTION_EMOJIS, CommentReaction, TaskComment

router = APIRouter(tags=["comments"])

REACTION_EMOJI_SET = frozenset(REACTION_EMOJIS)


class ReactionIn(BaseModel):
    # Wire v1.4: the reaction's person is the author (renamed from owner_id -
    # the "owner" concept is fully deprecated, TERMINOLOGY.md §2).
    author_id: str
    emoji: str


@router.post("/tasks/{task_id}/comments", response_model=TaskComment, status_code=201)
def create_comment(
    task_id: str,
    payload: TaskComment,
    principal: Principal = Depends(authz.require_session),
):
    if payload.task_id != task_id:
        raise CodedHTTPException(422, "mismatch", "task_id does not match the URL.")
    conn = database.connect()
    try:
        task = database.get_task(conn, task_id)
        if task is None:
            raise HTTPException(status_code=404, detail=f"Task '{task_id}' not found.")
        if payload.author_id is not None and database.get_row(conn, "members", payload.author_id) is None:
            raise CodedHTTPException(
                422, "unknown_author", f"Member '{payload.author_id}' not found."
            )
        with conn:
            database.insert_task_comment(conn, payload.model_dump())
            events.make_event(
                conn,
                "task_commented",
                f"Task \u201c{task['title']}\u201d commented",
                entity_type="task",
                entity_id=task_id,
            )
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="comment_created",
                workspace_id=principal.workspace_id, entity_type="task_comment",
                entity_id=payload.id, changes=None,
            )
        return payload
    except sqlite3.IntegrityError as exc:
        code, detail = integrity_code_detail(exc)
        raise CodedHTTPException(409, code, detail) from None
    finally:
        conn.close()


@router.get("/comments", response_model=list[TaskComment])
def list_comments():
    conn = database.connect()
    try:
        return database.list_task_comments(conn)
    finally:
        conn.close()

@router.patch("/comments/{comment_id}", response_model=TaskComment)
def update_comment(
    comment_id: str,
    payload: TaskComment,
    principal: Principal = Depends(authz.require_session),
):
    if payload.id != comment_id:
        raise CodedHTTPException(422, "mismatch", "id does not match the URL.")
    conn = database.connect()
    try:
        before = database.get_task_comment(conn, comment_id)
        if before is None:
            raise HTTPException(status_code=404, detail=f"Comment '{comment_id}' not found.")
        authz.require_comment_write(principal, before)
        if payload.author_id is not None and database.get_row(conn, "members", payload.author_id) is None:
            raise CodedHTTPException(
                422, "unknown_author", f"Member '{payload.author_id}' not found."
            )
        with conn:
            database.update_task_comment(conn, payload.model_dump())
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="comment_updated",
                workspace_id=principal.workspace_id, entity_type="task_comment",
                entity_id=comment_id,
                changes=audit.diff_fields(before, database.get_task_comment(conn, comment_id)),
            )
        return payload
    finally:
        conn.close()


@router.delete("/comments/{comment_id}", status_code=204)
def delete_comment(comment_id: str, principal: Principal = Depends(authz.require_session)):
    conn = database.connect()
    try:
        before = database.get_task_comment(conn, comment_id)
        if before is None:
            raise HTTPException(status_code=404, detail=f"Comment '{comment_id}' not found.")
        authz.require_comment_write(principal, before)
        with conn:
            # The snapshot is taken BEFORE the delete: the audit row is the
            # only surviving copy (the delete cascades its reactions).
            snapshot = audit.snapshot(before)
            database.delete_task_comment(conn, comment_id)
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="comment_deleted",
                workspace_id=principal.workspace_id, entity_type="task_comment",
                entity_id=comment_id, changes=snapshot,
            )
    finally:
        conn.close()


@router.post("/comments/{comment_id}/reactions", status_code=200)
def toggle_reaction(
    comment_id: str,
    payload: ReactionIn,
    principal: Principal = Depends(authz.require_session),
):
    if payload.emoji not in REACTION_EMOJI_SET:
        raise CodedHTTPException(
            422, "unknown_emoji", f"Emoji '{payload.emoji}' is not in the allowlist."
        )
    conn = database.connect()
    try:
        if database.get_task_comment(conn, comment_id) is None:
            raise HTTPException(status_code=404, detail=f"Comment '{comment_id}' not found.")
        if database.get_row(conn, "members", payload.author_id) is None:
            raise CodedHTTPException(
                422, "unknown_member", f"Member '{payload.author_id}' not found."
            )
        # The id the toggle will act on: the new row when created, the
        # existing one when it removes (the audit names the reaction either
        # way - toggle_comment_reaction only answers a boolean).
        existing = conn.execute(
            "SELECT id FROM comment_reactions"
            " WHERE comment_id = ? AND author_id = ? AND emoji = ?",
            (comment_id, payload.author_id, payload.emoji),
        ).fetchone()
        reaction_id = f"reaction-{uuid.uuid4()}"
        created = False
        with conn:
            created = database.toggle_comment_reaction(
                conn,
                comment_id,
                payload.author_id,
                payload.emoji,
                reaction_id,
                events.utcnow_z(),
            )
            audit.insert_audit(
                conn, actor_id=principal.account_id,
                action="reaction_added" if created else "reaction_removed",
                workspace_id=principal.workspace_id, entity_type="comment_reaction",
                entity_id=reaction_id if created else (existing["id"] if existing else None),
                changes=None,
            )
        reaction = None
        if created:
            reaction = CommentReaction(
                id=reaction_id,
                comment_id=comment_id,
                author_id=payload.author_id,
                emoji=payload.emoji,
                created_at=events.utcnow_z(),
            )
        return {"created": created, "reaction": reaction}
    finally:
        conn.close()


@router.delete("/comments/{comment_id}/reactions/{reaction_id}", status_code=204)
def delete_reaction(
    comment_id: str,
    reaction_id: str,
    principal: Principal = Depends(authz.require_session),
):
    conn = database.connect()
    try:
        row = conn.execute(
            "SELECT id, comment_id, author_id, emoji, created_at FROM comment_reactions"
            " WHERE id = ?",
            (reaction_id,),
        ).fetchone()
        if row is None or row["comment_id"] != comment_id:
            raise HTTPException(status_code=404, detail=f"Reaction '{reaction_id}' not found.")
        authz.require_reaction_delete(principal, row)
        with conn:
            snapshot = audit.snapshot(row)  # before the delete: the only copy
            database.delete_comment_reaction(conn, reaction_id)
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="reaction_removed",
                workspace_id=principal.workspace_id, entity_type="comment_reaction",
                entity_id=reaction_id, changes=snapshot,
            )
    finally:
        conn.close()
