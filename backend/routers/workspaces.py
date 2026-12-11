"""Workspace endpoints (User Login epic, task E39.6; docs/auth/DESIGN.md §4-§7).

GET   /workspaces               - my memberships (the switcher data; the
                                  switcher UI itself is future scope, #11)
POST  /workspaces/{id}/activate - set the session's active workspace
                                  (membership required)
PATCH /workspaces/{id}          - {assignee_member_id}: Manager-only, and the
                                  target must be a manager-role Member OF THAT
                                  workspace (the same-workspace invariant, §6)

The demotion-block rule lives with the role endpoint it belongs to
(``PATCH /members/{id}/role`` refuses to demote the Member who holds the
workspace assignee - FRONTEND.md §8), not here.

Writes are audited inside their own transaction (docs/auth/AUDIT.md §3-§4:
``workspace_assignee_changed``, ``workspace_activated``).
"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from backend import audit, authz, database, events, sessions
from backend.authz import Principal
from backend.observability import CodedHTTPException

router = APIRouter(prefix="/workspaces", tags=["workspaces"])


class WorkspaceAssigneeIn(BaseModel):
    """The workspace's assignee: a manager-role Member, or null to clear."""

    assignee_member_id: str | None = None


def _workspace_or_404(conn: sqlite3.Connection, workspace_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM workspaces WHERE id = ?", (workspace_id,)).fetchone()
    if row is None:
        raise CodedHTTPException(404, "not_found", f"Workspace '{workspace_id}' not found.")
    return row


@router.get("")
def list_workspaces(principal: Principal = Depends(authz.require_session)) -> list[dict]:
    """Every workspace this account is a Member of, with its role."""
    conn = database.connect()
    try:
        return sessions.memberships(conn, principal.account_id)
    finally:
        conn.close()


@router.post("/{workspace_id}/activate")
def activate_workspace(
    workspace_id: str,
    request: Request,
    principal: Principal = Depends(authz.require_session),
) -> dict:
    """Point the session at one of my workspaces (one session = one active
    workspace, §7). Audited with the from/to pair."""
    session_row = request.state.session_row
    conn = database.connect()
    try:
        _workspace_or_404(conn, workspace_id)
        listed = sessions.memberships(conn, principal.account_id)
        if not any(m["workspace_id"] == workspace_id for m in listed):
            raise CodedHTTPException(
                403, "permission_denied", "You are not a member of that workspace."
            )
        from_workspace = session_row["active_workspace_id"]
        with conn:
            conn.execute(
                "UPDATE sessions SET active_workspace_id = ? WHERE id = ?",
                (workspace_id, session_row["id"]),
            )
            audit.insert_audit(
                conn,
                actor_id=principal.account_id,
                action="workspace_activated",
                workspace_id=workspace_id,
                entity_type="workspace",
                entity_id=workspace_id,
                changes={"from": from_workspace, "to": workspace_id},
            )
        return {"status": "ok", "active_workspace_id": workspace_id}
    finally:
        conn.close()


@router.patch("/{workspace_id}")
def update_workspace(
    workspace_id: str,
    payload: WorkspaceAssigneeIn,
    principal: Principal = Depends(authz.require_session),
) -> dict:
    """Set (or clear) the workspace assignee - Manager-only, and the target
    must be a manager-role Member of that workspace."""
    authz.require_manager(principal)
    conn = database.connect()
    try:
        workspace = _workspace_or_404(conn, workspace_id)
        if workspace_id != principal.workspace_id:
            # Tenancy (§7): a session acts in its active workspace only.
            raise CodedHTTPException(
                403, "permission_denied",
                "The workspace assignee can only be changed in the active workspace.",
            )
        target = payload.assignee_member_id
        if target is not None:
            member = conn.execute(
                "SELECT id, name, role, workspace_id FROM members WHERE id = ?", (target,)
            ).fetchone()
            if member is None:
                raise CodedHTTPException(
                    422, "unknown_reference",
                    f"assignee_member_id references unknown member '{target}'.",
                )
            if member["workspace_id"] != workspace_id:
                raise CodedHTTPException(
                    403, "permission_denied",
                    "The workspace assignee must be a member of that workspace.",
                )
            if member["role"] != "manager":
                raise CodedHTTPException(
                    403, "permission_denied",
                    f"“{member['name']}” is not a Manager — only a Manager can hold the "
                    "workspace assignee responsibility.",
                )
        with conn:
            conn.execute(
                "UPDATE workspaces SET assignee_member_id = ?, updated_at = ? WHERE id = ?",
                (target, events.utcnow_z(), workspace_id),
            )
            audit.insert_audit(
                conn,
                actor_id=principal.account_id,
                action="workspace_assignee_changed",
                workspace_id=workspace_id,
                entity_type="workspace",
                entity_id=workspace_id,
                changes={"from": workspace["assignee_member_id"], "to": target},
            )
        return database.get_workspace_row(conn)
    finally:
        conn.close()