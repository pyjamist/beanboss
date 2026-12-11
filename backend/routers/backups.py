"""Backup and restore endpoints (data safety).

Backups are consistent VACUUM INTO snapshots of the database file
(backend/backups.py). Restore is verified before and after the
replacement; a failed restore leaves the database unchanged.

Authorization (task E39.6; docs/auth/DESIGN.md §6): the whole admin surface
is Manager-only - a backup is a full copy of the database (every account,
session and audit row) and a restore replaces the live file, so neither is
something a Developer role may do (flagged interpretation #10).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends

from backend import authz, backups
from backend.authz import Principal
from backend.observability import CodedHTTPException

router = APIRouter(prefix="/backups", tags=["backups"])


def _raise(error: backups.BackupError) -> None:
    raise CodedHTTPException(error.status, error.code, error.detail) from error


@router.get("")
def list_backups(principal: Principal = Depends(authz.require_session)) -> list[dict]:
    """All backups, newest first (Manager-only)."""
    authz.require_manager(principal)
    return backups.list_backups()


@router.post("", status_code=201)
def create_backup(principal: Principal = Depends(authz.require_session)) -> dict:
    """Take a backup snapshot now (and prune beyond the retention count)."""
    authz.require_manager(principal)
    try:
        return backups.create_backup()
    except backups.BackupError as error:
        _raise(error)


@router.delete("/{name}", status_code=204)
def delete_backup(name: str, principal: Principal = Depends(authz.require_session)):
    authz.require_manager(principal)
    try:
        backups.delete_backup(name)
    except backups.BackupError as error:
        _raise(error)


@router.post("/{name}/restore")
def restore_backup(name: str, principal: Principal = Depends(authz.require_session)) -> dict:
    """One-click restore: the workspace returns to the backup's state.

    Verified before commit (integrity, migrations, row counts) and again
    after; on failure the previous database is kept unchanged (409).
    """
    authz.require_manager(principal)
    try:
        return backups.restore_backup(name)
    except backups.BackupError as error:
        _raise(error)
