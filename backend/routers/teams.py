"""Team endpoints - CRUD. Deleting a team cascades its memberships (the
members survive - wire v1.4, flagged interpretation #2; this replaces the old
blocking guard against the owners.team_id RESTRICT FK, which the member_teams
junction supersedes)."""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, HTTPException

from backend import audit, authz
from backend.authz import Principal
from backend.observability import CodedHTTPException, integrity_code_detail


from backend import database, events
from schema.models import Team

router = APIRouter(prefix="/teams", tags=["teams"])


@router.get("", response_model=list[Team])
def list_teams():
    conn = database.connect()
    try:
        return database._list(conn, "teams")
    finally:
        conn.close()


@router.get("/{team_id}", response_model=Team)
def get_team(team_id: str):
    conn = database.connect()
    try:
        team = database.get_row(conn, "teams", team_id)
        if team is None:
            raise HTTPException(status_code=404, detail=f"Team '{team_id}' not found.")
        return team
    finally:
        conn.close()


@router.post("", response_model=Team, status_code=201)
def create_team(payload: Team, principal: Principal = Depends(authz.require_session)):
    authz.require_manager(principal)  # entity writes are Manager-only (§6)
    d = payload.model_dump()
    conn = database.connect()
    try:
        with conn:
            database.insert_row(conn, "teams", d)
            events.make_event(conn, "team_created", f"Team “{d['name']}” created",
                              entity_type="team", entity_id=d["id"], entity_label=d["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="team_created",
                workspace_id=principal.workspace_id, entity_type="team",
                entity_id=d["id"],
                changes=None,
            )
        return payload
    except sqlite3.IntegrityError as exc:
        code, detail = integrity_code_detail(exc)
        raise CodedHTTPException(409, code, detail) from None
    finally:
        conn.close()


@router.patch("/{team_id}", response_model=Team)
def update_team(
    team_id: str,
    payload: Team,
    principal: Principal = Depends(authz.require_session),
):
    authz.require_manager(principal)
    d = payload.model_dump()
    if d["id"] != team_id:
        raise HTTPException(status_code=400, detail="Body id does not match the team in the URL.")
    conn = database.connect()
    try:
        before = database.get_row(conn, "teams", team_id)
        if before is None:
            raise HTTPException(status_code=404, detail=f"Team '{team_id}' not found.")
        with conn:
            database.update_row(conn, "teams", team_id, d)
            events.make_event(conn, "team_updated", f"Team “{d['name']}” updated",
                              entity_type="team", entity_id=team_id, entity_label=d["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="team_updated",
                workspace_id=principal.workspace_id, entity_type="team",
                entity_id=team_id,
                changes=audit.diff_fields(before, database.get_row(conn, "teams", team_id)),
            )
        return payload
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Team '{team_id}' not found.") from None
    finally:
        conn.close()


@router.delete("/{team_id}", status_code=204)
def delete_team(team_id: str, principal: Principal = Depends(authz.require_session)):
    # Wire v1.4 / flagged interpretation #2: deleting a team CASCADES its
    # memberships (member_teams) - the members survive, they just lose the
    # team link. This replaces the old blocking guard ("move or delete its
    # N owners first"); the client's confirm message adapts (E39.7).
    authz.require_manager(principal)
    conn = database.connect()
    try:
        team = database.get_row(conn, "teams", team_id)
        if team is None:
            raise HTTPException(status_code=404, detail=f"Team '{team_id}' not found.")
        with conn:
            snapshot = audit.snapshot(team)  # before the delete: the only copy
            database.delete_row(conn, "teams", team_id)
            events.make_event(conn, "team_deleted", f"Team “{team['name']}” deleted",
                              entity_type="team", entity_id=team_id, entity_label=team["name"])
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="team_deleted",
                workspace_id=principal.workspace_id, entity_type="team",
                entity_id=team_id,
                changes=snapshot,
            )
    finally:
        conn.close()
