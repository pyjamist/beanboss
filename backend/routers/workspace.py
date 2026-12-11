"""Workspace-level endpoint: load.

GET /workspace - the full workspace document (an empty document when the
database has no rows, e.g. before the first user action after a manual wipe).

The database is migrated and seeded by alembic (backend/migrations/); there
is no import/export/reset surface - the live database is the source of truth
and the browser performs every other operation through the per-resource
endpoints.
"""
from __future__ import annotations

from fastapi import APIRouter

from backend import database, events
from schema.models import SCHEMA_VERSION, WorkspaceDocument

router = APIRouter(prefix="/workspace", tags=["workspace"])


def _document(conn) -> dict:
    return {
        "schema_version": SCHEMA_VERSION,
        "exported_at": events.utcnow_z(),
        # Wire v1.4: the document is per-workspace - the workspace block
        # identifies it (the migration chain seeds exactly one; E39.5 scopes
        # this to the session's active workspace).
        "workspace": database.get_workspace_row(conn),
        "teams": database._list(conn, "teams"),
        "members": database._list(conn, "members"),
        "projects": database._list(conn, "projects"),
        "stories": database._list(conn, "stories"),
        "labels": database.list_labels(conn),
        "tasks": database.list_tasks(conn),
        "task_comments": database.list_task_comments(conn),
        "comment_reactions": database.list_comment_reactions(conn),
        "activities": database.list_activities(conn, database.MAX_ACTIVITY_EVENTS),
    }


@router.get("", response_model=WorkspaceDocument)
def get_workspace():
    """Load the whole workspace (always 200; empty document when unpopulated).

    The seven collection reads run inside one read transaction so the
    document is a single consistent snapshot. Without it, each read is its
    own autocommit snapshot: a concurrent commit landing between the tasks
    read and the activities read (e.g. a task created while another client
    resyncs) would assemble a document whose activities reference a task the
    document's own tasks list lacks - the wire cross-reference validation
    would reject it with a 500.
    """
    conn = database.connect()
    try:
        conn.execute("BEGIN")
        try:
            return _document(conn)
        finally:
            conn.execute("ROLLBACK")  # read-only: release the snapshot
    finally:
        conn.close()
