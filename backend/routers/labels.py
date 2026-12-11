"""Label endpoints - create-on-the-fly and delete (wire v1.1).

A label is a lightweight tag: no update endpoint (rename = delete + create),
no activity events (labels are not an EntityType in the wire contract).
Deleting a label cascades the task_links - the linked tasks keep existing
with one fewer label, the same spirit as the project/story SET NULL rule."""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, HTTPException

from backend import audit, authz, database
from backend.authz import Principal
from backend.observability import CodedHTTPException, integrity_code_detail
from schema.models import Label

router = APIRouter(prefix="/labels", tags=["labels"])


@router.get("", response_model=list[Label])
def list_labels():
    conn = database.connect()
    try:
        return database.list_labels(conn)
    finally:
        conn.close()


@router.get("/{label_id}", response_model=Label)
def get_label(label_id: str):
    conn = database.connect()
    try:
        label = database.get_label(conn, label_id)
        if label is None:
            raise HTTPException(status_code=404, detail=f"Label '{label_id}' not found.")
        return label
    finally:
        conn.close()


@router.post("", response_model=Label, status_code=201)
def create_label(payload: Label, principal: Principal = Depends(authz.require_session)):
    # Label creation is open to both roles (DESIGN.md §6: "create labels
    # | ✓ any | ✓ any"); labels carry no activity event, but they ARE
    # audited (AUDIT.md §3).
    d = payload.model_dump()
    conn = database.connect()
    try:
        existing = conn.execute(
            "SELECT id FROM labels WHERE name = ? COLLATE NOCASE", (d["name"],)
        ).fetchone()
        if existing is not None:
            raise CodedHTTPException(
                409,
                "duplicate_name",
                f"A label named “{d['name']}” already exists.",
            )
        with conn:
            database.insert_label(conn, d)
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="label_created",
                workspace_id=principal.workspace_id, entity_type="label", entity_id=d["id"],
                changes=None,
            )
        return payload
    except sqlite3.IntegrityError as exc:
        code, detail = integrity_code_detail(exc)
        raise CodedHTTPException(409, code, detail) from None
    finally:
        conn.close()


@router.delete("/{label_id}", status_code=204)
def delete_label(label_id: str, principal: Principal = Depends(authz.require_session)):
    # Deleting a label is Manager-only (DESIGN.md §6: "delete label | ✓ | ✗").
    authz.require_manager(principal)
    conn = database.connect()
    try:
        label = database.get_label(conn, label_id)
        if label is None:
            raise HTTPException(status_code=404, detail=f"Label '{label_id}' not found.")
        with conn:
            snapshot = audit.snapshot(label)  # before the delete: the only copy
            database.delete_label(conn, label_id)
            audit.insert_audit(
                conn, actor_id=principal.account_id, action="label_deleted",
                workspace_id=principal.workspace_id, entity_type="label", entity_id=label_id,
                changes=snapshot,
            )
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Label '{label_id}' not found.") from None
    finally:
        conn.close()