"""Member endpoints - CRUD, the role change, and the ACL/audit wiring.

Deleting a member who still has tasks assigned is refused (409), mirroring
the client guard (the assignee FK is ON DELETE SET NULL as a safety net; the
guard keeps assignment changes explicit). Messages match the client: members
are 'added' and 'removed'.

Wire v1.4 (User Login epic, task E39.3): the Owner entity is fully deprecated
(docs/auth/TERMINOLOGY.md) - the route moved from /owners to /members, the
people collection is team_ids (many-to-many, D6), and Member carries the
per-workspace role + the optional login-account link.

Authorization (task E39.6; docs/auth/DESIGN.md §6): every write here is
Manager-only. ``PATCH /{member_id}/role`` additionally refuses a self-change
(flagged #9) and refuses to demote the Member who holds the workspace
assignee until it is reassigned (flagged #8 - FRONTEND.md §8 surfaces the
server's 403 string verbatim). Reads are open to every signed-in role.

Every mutation writes its audit row inside the same transaction
(docs/auth/AUDIT.md §3): ``member_created`` / ``member_updated`` /
``member_deleted`` (a full-row snapshot) / ``member_role_changed``.
"""
from __future__ import annotations

import sqlite3
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from backend import audit, authz, database, events
from backend.authz import Principal
from backend.observability import CodedHTTPException, integrity_code_detail


from schema.models import Member

router = APIRouter(prefix="/members", tags=["members"])


class MemberRoleIn(BaseModel):
    """The per-workspace role (DESIGN.md §6); anything else is a 422."""

    role: Literal["manager", "developer"]


def _check_team_refs(conn: sqlite3.Connection, team_ids: list) -> None:
    """Every team_ids entry must reference a known team (the wire validator
    checks the document; the service guards the API - 422, the unknown-reference
    convention)."""
    for i, team_id in enumerate(team_ids):
        if conn.execute("SELECT 1 FROM teams WHERE id = ?", (team_id,)).fetchone() is None:
            raise CodedHTTPException(
                422, "unknown_reference",
                f"team_ids[{i}] references unknown team id '{team_id}'.",
            )


@router.get("", response_model=list[Member])
def list_members():
    conn = database.connect()
    try:
        return database._list(conn, "members")
    finally:
        conn.close()


@router.get("/{member_id}", response_model=Member)
def get_member(member_id: str):
    conn = database.connect()
    try:
        member = database.get_row(conn, "members", member_id)
        if member is None:
            raise HTTPException(status_code=404, detail=f"Member '{member_id}' not found.")
        return member
    finally:
        conn.close()


@router.post("", response_model=Member, status_code=201)
def create_member(payload: Member, principal: Principal = Depends(authz.require_session)):
    authz.require_manager(principal)
    d = payload.model_dump()
    conn = database.connect()
    try:
        with conn:
            _check_team_refs(conn, d["team_ids"])
            database.insert_row(conn, "members", d)
            events.make_event(conn, "member_created", f"Member “{d['name']}” added",
                              entity_type="member", entity_id=d["id"], entity_label=d["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="member_created",
                workspace_id=principal.workspace_id, entity_type="member", entity_id=d["id"],
                changes=None,  # AUDIT.md §2: the row is the record
            )
        return payload
    except sqlite3.IntegrityError as exc:
        code, detail = integrity_code_detail(exc)
        raise CodedHTTPException(409, code, detail) from None
    finally:
        conn.close()


@router.patch("/{member_id}", response_model=Member)
def update_member(
    member_id: str,
    payload: Member,
    principal: Principal = Depends(authz.require_session),
):
    authz.require_manager(principal)
    d = payload.model_dump()
    if d["id"] != member_id:
        raise HTTPException(status_code=400, detail="Body id does not match the member in the URL.")
    conn = database.connect()
    try:
        before = database.get_row(conn, "members", member_id)
        if before is None:
            raise HTTPException(status_code=404, detail=f"Member '{member_id}' not found.")
        with conn:
            _check_team_refs(conn, d["team_ids"])
            database.update_row(conn, "members", member_id, d)
            events.make_event(conn, "member_updated", f"Member “{d['name']}” updated",
                              entity_type="member", entity_id=member_id, entity_label=d["name"])
            after = database.get_row(conn, "members", member_id)
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="member_updated",
                workspace_id=principal.workspace_id, entity_type="member", entity_id=member_id,
                changes=audit.diff_fields(before, after),
            )
        return payload
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Member '{member_id}' not found.") from None
    finally:
        conn.close()


@router.patch("/{member_id}/role", response_model=Member)
def update_member_role(
    member_id: str,
    payload: MemberRoleIn,
    principal: Principal = Depends(authz.require_session),
):
    """Manager-only role change (DESIGN.md §6).

    Two refusals, both flagged interpretations:
    - your own role (flagged #9 - the UI row is inert with this title),
    - demoting the Member who holds the workspace assignee until the
      responsibility is reassigned (flagged #8).
    """
    authz.require_role_change(principal, member_id)
    conn = database.connect()
    try:
        member = database.get_row(conn, "members", member_id)
        if member is None:
            raise HTTPException(status_code=404, detail=f"Member '{member_id}' not found.")
        if payload.role == member["role"]:
            return member  # a no-op: no audit row, no event
        workspace = database.get_workspace_row(conn) or {}
        if (
            payload.role == "developer"
            and workspace.get("assignee_member_id") == member_id
        ):
            raise CodedHTTPException(403, "permission_denied", authz.ASSIGNEE_DEMOTION_BLOCKED)
        with conn:
            conn.execute(
                "UPDATE members SET role = ?, updated_at = ? WHERE id = ?",
                (payload.role, events.utcnow_z(), member_id),
            )
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="member_role_changed",
                workspace_id=principal.workspace_id, entity_type="member", entity_id=member_id,
                changes={"from": member["role"], "to": payload.role},
            )
        return database.get_row(conn, "members", member_id)
    finally:
        conn.close()


@router.delete("/{member_id}", status_code=204)
def delete_member(member_id: str, principal: Principal = Depends(authz.require_session)):
    authz.require_manager(principal)
    conn = database.connect()
    try:
        member = database.get_row(conn, "members", member_id)
        if member is None:
            raise HTTPException(status_code=404, detail=f"Member '{member_id}' not found.")
        assigned = database.count_tasks_for(conn, "assignee_id", member_id)
        if assigned > 0:
            raise CodedHTTPException(
                409, "member_referenced",
                f"Cannot delete “{member['name']}” — reassign the {assigned} "
                f"{'task' if assigned == 1 else 'tasks'} assigned to them first.",
            )
        with conn:
            # The snapshot is taken BEFORE the delete: the audit row is the
            # only surviving copy of the entity (AUDIT.md §2).
            snapshot = audit.snapshot(member)
            database.delete_row(conn, "members", member_id)
            events.make_event(conn, "member_deleted", f"Member “{member['name']}” removed",
                              entity_type="member", entity_id=member_id,
                              entity_label=member["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="member_deleted",
                workspace_id=principal.workspace_id, entity_type="member", entity_id=member_id,
                changes=snapshot,
            )
    finally:
        conn.close()
