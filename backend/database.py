"""SQLite persistence for the BeanBoss API.

The schema and the initial data are managed by **alembic** migrations
(``backend/migrations/versions/``); ``run_migrations()`` brings the database
to the latest revision at service startup (idempotent - the alembic_version
table makes it a no-op when already up to date). The DDL referenced by the
migrations mirrors ``src/lib/persistence/schema.sql`` (kept in sync by
review; ``tests/test_sqlite_schema.py`` exercises that file directly).

Values cross the database boundary in the wire format - snake_case keys,
ISO-8601 UTC second-precision timestamps - so the Pydantic models in
``schema/models.py`` validate request and response bodies unchanged.

Concurrency model: a local, single-user service. Each request opens its own
connection (WAL mode); writes are short, single-connection transactions.
"""
from __future__ import annotations

import os
import sqlite3
from datetime import datetime, timezone
from typing import Any

from backend import config

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INI_PATH = os.path.join(ROOT, "alembic.ini")

#: The app keeps the most recent N activity events (the cap comes from
#: backend/config.yaml via config.py; mirrors the client's own window).
MAX_ACTIVITY_EVENTS = config.max_activity_events()

#: The workspace every row belongs to (wire v1.4, tenancy - migration 0013).
#: Interim until the auth dependency lands (task E39.5): the session's active
#: workspace replaces this constant, and the reads below scope by it.
DEFAULT_WORKSPACE_ID = "workspace-beanboss"


def _utcnow_z() -> str:
    """Service clock: ISO-8601 UTC, second precision - mirrors
    ``events.utcnow_z`` (database.py cannot import events; events imports
    database)."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def db_path() -> str:
    """Database file location (backend/config.yaml; BEANBOSS_DB overrides)."""
    return config.db_path()


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(db_path())
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    # Wait - rather than fail at once - when another connection holds the write
    # lock. The single-shot auth operations depend on this: a losing writer in
    # BEGIN IMMEDIATE blocks here until the winner commits, so its guard SELECT
    # or conditional UPDATE then matches no row and it is refused 409/403.
    # sqlite3.connect() already defaults to timeout=5.0 (the same 5000 ms), so
    # this pins an invariant the auth contract relies on instead of inheriting
    # it silently - ``PRAGMA busy_timeout = 0`` would turn every race into an
    # unhandled "database is locked" (a 500) and make the atomicity work
    # correct but unreachable.
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


def current_revision() -> str | None:
    """The applied alembic revision, or None when no migration has run yet."""
    conn = connect()
    try:
        row = conn.execute("SELECT version_num FROM alembic_version").fetchone()
        return row[0] if row is not None else None
    except sqlite3.OperationalError:
        return None  # alembic_version table does not exist yet
    finally:
        conn.close()


def run_migrations() -> None:
    """Apply any pending alembic migrations (no-op when already at head).

    Called once at service startup (backend/api.py lifespan) and by the test
    fixtures. Creates the database file if it does not exist yet.
    """
    path = db_path()
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    sqlite3.connect(path).close()  # ensure the file exists
    from alembic import command
    from alembic.config import Config

    cfg = Config(INI_PATH)
    cfg.set_main_option("script_location", os.path.join(ROOT, "backend", "migrations"))
    command.upgrade(cfg, "head")


def wipe_all(conn: sqlite3.Connection) -> None:
    """Delete every tenant row (test fixtures start from an empty database).

    The seeded workspace ROOT is kept: every tenant table carries
    ``workspace_id NOT NULL`` (wire v1.4, tenancy), so deleting the root
    would leave the database unable to accept inserts. The 0013 seed's
    workspace assignee self-clears (the member deletion cascades SET NULL).
    """
    conn.executescript(
        "DELETE FROM audit_events;"
        "DELETE FROM password_reset_otps;"
        "DELETE FROM sessions;"
        "DELETE FROM accounts;"
        "DELETE FROM comment_reactions;"
        "DELETE FROM task_comments;"
        "DELETE FROM activities;"
        "DELETE FROM task_labels;"
        "DELETE FROM task_dependencies;"
        "DELETE FROM tasks;"
        "DELETE FROM labels;"
        "DELETE FROM stories;"
        "DELETE FROM projects;"
        "DELETE FROM member_teams;"
        "DELETE FROM members;"
        "DELETE FROM teams;"
    )


# ---------------------------------------------------------------------------
# Row <-> wire mapping
# ---------------------------------------------------------------------------

def _team(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _member(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    # Team membership is the many-to-many junction (wire v1.4, D6): the wire
    # field is team_ids, ordered for a stable document.
    team_ids = [
        r["team_id"]
        for r in conn.execute(
            "SELECT team_id FROM member_teams WHERE member_id = ? ORDER BY team_id",
            (row["id"],),
        )
    ]
    return {
        "id": row["id"],
        "name": row["name"],
        "team_ids": team_ids,
        # Per-person planning capacity (wire v1.3, migration 0011).
        "capacity_hours_per_day": row["capacity_hours_per_day"],
        # Per-workspace role + the optional login-account link (wire v1.4).
        "role": row["role"],
        "account_id": row["account_id"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def get_workspace_row(conn: sqlite3.Connection) -> dict[str, Any] | None:
    """The workspace root block (wire v1.4): the document is per-workspace.

    The migration chain seeds exactly one workspace; the row is the tenant
    root (wipe_all keeps it). E39.5 scopes this to the session's active
    workspace."""
    row = conn.execute(
        "SELECT id, name, assignee_member_id, created_at, updated_at "
        "FROM workspaces ORDER BY created_at, id LIMIT 1"
    ).fetchone()
    return dict(row) if row is not None else None


def _project(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "status": row["status"],
        "progress": row["progress"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _story(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "progress": row["progress"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _label(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "color": row["color"],
    }


def _task(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    d: dict[str, Any] = {
        "id": row["id"],
        "title": row["title"],
        "description": row["description"],
        # Assignee (wire v1.4, D5): nullable - null means Unassigned.
        "assignee_id": row["assignee_id"],
        "project_id": row["project_id"],
        "story_id": row["story_id"],
        "parent_id": row["parent_id"],
        "status": row["status"],
        "priority": row["priority"],
        "due_date": row["due_date"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "status_changed_at": row["status_changed_at"],
        # Estimated effort in hours (wire v1.3, migration 0011).
        "estimated_effort_hours": row["estimated_effort_hours"],
    }
    d["depends_on"] = [
        r["depends_on_id"]
        for r in conn.execute(
            "SELECT depends_on_id FROM task_dependencies WHERE task_id = ? "
            "ORDER BY depends_on_id",
            (d["id"],),
        )
    ]
    # Label ids in alphabetical label order (the picker's display order).
    d["label_ids"] = [
        r["label_id"]
        for r in conn.execute(
            "SELECT tl.label_id FROM task_labels tl "
            "JOIN labels l ON l.id = tl.label_id "
            "WHERE tl.task_id = ? ORDER BY l.name COLLATE NOCASE",
            (d["id"],),
        )
    ]
    return d


def _activity(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "type": row["type"],
        "entity_type": row["entity_type"],
        "entity_id": row["entity_id"],
        "entity_label": row["entity_label"],
        "message": row["message"],
        "timestamp": row["timestamp"],
    }


# ---------------------------------------------------------------------------
# Simple collection CRUD (teams / members / projects / stories)
# ---------------------------------------------------------------------------

def _list(conn: sqlite3.Connection, table: str) -> list[dict[str, Any]]:
    rows = conn.execute(f"SELECT * FROM {table} ORDER BY created_at, id").fetchall()
    if table == "members":
        return [_member(conn, r) for r in rows]
    mapper = {"teams": _team, "projects": _project, "stories": _story}[table]
    return [mapper(r) for r in rows]


def get_row(conn: sqlite3.Connection, table: str, entity_id: str) -> dict[str, Any] | None:
    row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (entity_id,)).fetchone()
    if row is None:
        return None
    if table == "members":
        return _member(conn, row)
    mapper = {"teams": _team, "projects": _project, "stories": _story}[table]
    return mapper(row)


def insert_row(conn: sqlite3.Connection, table: str, d: dict[str, Any]) -> None:
    if table == "teams":
        conn.execute(
            "INSERT INTO teams (id, name, description, workspace_id, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (d["id"], d["name"], d["description"], DEFAULT_WORKSPACE_ID,
             d["created_at"], d["updated_at"]),
        )
    elif table == "members":
        conn.execute(
            "INSERT INTO members (id, name, workspace_id, role, account_id, "
            "created_at, updated_at, capacity_hours_per_day) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (d["id"], d["name"], DEFAULT_WORKSPACE_ID, d["role"],
             d.get("account_id"), d["created_at"], d["updated_at"],
             d["capacity_hours_per_day"]),
        )
        # Team membership (wire v1.4, D6): the junction rows from team_ids.
        for team_id in d["team_ids"]:
            conn.execute(
                "INSERT INTO member_teams (member_id, team_id) VALUES (?, ?)",
                (d["id"], team_id),
            )
    elif table == "projects":
        conn.execute(
            "INSERT INTO projects (id, name, description, status, progress, workspace_id, "
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (d["id"], d["name"], d["description"], d["status"], d["progress"],
             DEFAULT_WORKSPACE_ID, d["created_at"], d["updated_at"]),
        )
    elif table == "stories":
        conn.execute(
            "INSERT INTO stories (id, name, description, progress, workspace_id, "
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (d["id"], d["name"], d["description"], d["progress"],
             DEFAULT_WORKSPACE_ID, d["created_at"], d["updated_at"]),
        )
    else:
        raise ValueError(f"unsupported table: {table}")


def update_row(conn: sqlite3.Connection, table: str, entity_id: str, d: dict[str, Any]) -> None:
    """Full-entity update. Raises KeyError when the id is unknown."""
    if table == "teams":
        cur = conn.execute(
            "UPDATE teams SET name = ?, description = ?, updated_at = ? WHERE id = ?",
            (d["name"], d["description"], d["updated_at"], entity_id),
        )
    elif table == "members":
        cur = conn.execute(
            "UPDATE members SET name = ?, capacity_hours_per_day = ?, role = ?, "
            "account_id = ?, updated_at = ? WHERE id = ?",
            (d["name"], d["capacity_hours_per_day"], d["role"],
             d.get("account_id"), d["updated_at"], entity_id),
        )
        # Replace the junction rows (D6: team_ids is the full membership).
        conn.execute("DELETE FROM member_teams WHERE member_id = ?", (entity_id,))
        for team_id in d["team_ids"]:
            conn.execute(
                "INSERT INTO member_teams (member_id, team_id) VALUES (?, ?)",
                (entity_id, team_id),
            )
    elif table == "projects":
        cur = conn.execute(
            "UPDATE projects SET name = ?, description = ?, status = ?, progress = ?, "
            "updated_at = ? WHERE id = ?",
            (d["name"], d["description"], d["status"], d["progress"], d["updated_at"], entity_id),
        )
    elif table == "stories":
        cur = conn.execute(
            "UPDATE stories SET name = ?, description = ?, progress = ?, updated_at = ? WHERE id = ?",
            (d["name"], d["description"], d["progress"], d["updated_at"], entity_id),
        )
    else:
        raise ValueError(f"unsupported table: {table}")
    if cur.rowcount == 0:
        raise KeyError(entity_id)


def _purge_entity_events(conn: sqlite3.Connection, entity_type: str, entity_id: str) -> None:
    """Delete the entity's past activity events when the entity is deleted.

    The wire contract allows only ``*_deleted`` events to reference a missing
    entity; keeping older events (created/updated/...) would leave the
    database in a state the workspace document cannot express -
    ``GET /workspace`` would fail response validation. The ``*_deleted``
    tombstone appended by the caller is the one event allowed to outlive its
    entity, so it is kept.
    """
    conn.execute(
        "DELETE FROM activities WHERE entity_type = ? AND entity_id = ? AND type != ?",
        (entity_type, entity_id, f"{entity_type}_deleted"),
    )


def delete_row(conn: sqlite3.Connection, table: str, entity_id: str) -> None:
    """Delete one row. FK RESTRICT violations raise sqlite3.IntegrityError;
    unknown ids raise KeyError. Raises ValueError on an unsupported table."""
    if table not in ("teams", "members", "projects", "stories"):
        raise ValueError(f"unsupported table: {table}")
    cur = conn.execute(f"DELETE FROM {table} WHERE id = ?", (entity_id,))
    if cur.rowcount == 0:
        raise KeyError(entity_id)
    # tables are plural, wire entity types are singular
    _purge_entity_events(conn, table[:-1], entity_id)


# ---------------------------------------------------------------------------
# Labels (wire v1.1)
# ---------------------------------------------------------------------------

def list_labels(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute("SELECT * FROM labels ORDER BY name COLLATE NOCASE, id").fetchall()
    return [_label(r) for r in rows]


def get_label(conn: sqlite3.Connection, label_id: str) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM labels WHERE id = ?", (label_id,)).fetchone()
    return _label(row) if row is not None else None


def insert_label(conn: sqlite3.Connection, d: dict[str, Any]) -> None:
    conn.execute(
        "INSERT INTO labels (id, name, color, workspace_id) VALUES (?, ?, ?, ?)",
        (d["id"], d["name"], d["color"], DEFAULT_WORKSPACE_ID),
    )


def delete_label(conn: sqlite3.Connection, label_id: str) -> None:
    """Delete a label; its task_links disappear via ON DELETE CASCADE."""
    cur = conn.execute("DELETE FROM labels WHERE id = ?", (label_id,))
    if cur.rowcount == 0:
        raise KeyError(label_id)


def list_task_comments(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute("SELECT * FROM task_comments ORDER BY created_at, id").fetchall()
    return [dict(r) for r in rows]


def get_task_comment(conn: sqlite3.Connection, comment_id: str) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM task_comments WHERE id = ?", (comment_id,)).fetchone()
    return dict(row) if row is not None else None


def insert_task_comment(conn: sqlite3.Connection, d: dict[str, Any]) -> None:
    conn.execute(
        "INSERT INTO task_comments (id, task_id, author_id, body, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (d["id"], d["task_id"], d["author_id"], d["body"], d["created_at"], d["updated_at"]),
    )


def update_task_comment(conn: sqlite3.Connection, d: dict[str, Any]) -> None:
    conn.execute(
        "UPDATE task_comments SET author_id = ?, body = ?, updated_at = ? WHERE id = ?",
        (d["author_id"], d["body"], d["updated_at"], d["id"]),
    )


def delete_task_comment(conn: sqlite3.Connection, comment_id: str) -> None:
    """Delete a comment; its reactions disappear via ON DELETE CASCADE."""
    cur = conn.execute("DELETE FROM task_comments WHERE id = ?", (comment_id,))
    if cur.rowcount == 0:
        raise KeyError(comment_id)


def list_comment_reactions(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute("SELECT * FROM comment_reactions ORDER BY created_at, id").fetchall()
    return [dict(r) for r in rows]


def toggle_comment_reaction(
    conn: sqlite3.Connection,
    comment_id: str,
    author_id: str,
    emoji: str,
    reaction_id: str,
    created_at: str,
) -> bool:
    """Create the (comment, author, emoji) reaction; when the triple already
    exists, delete it instead (the UI toggles, the UNIQUE constraint keeps
    one reaction per author per emoji). True when created, False when the
    existing one was removed. (The person column was owner_id until wire
    v1.4 / migration 0013 renamed it author_id.)"""
    existing = conn.execute(
        "SELECT id FROM comment_reactions WHERE comment_id = ? AND author_id = ? AND emoji = ?",
        (comment_id, author_id, emoji),
    ).fetchone()
    if existing is None:
        conn.execute(
            "INSERT INTO comment_reactions (id, comment_id, author_id, emoji, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (reaction_id, comment_id, author_id, emoji, created_at),
        )
        return True
    conn.execute("DELETE FROM comment_reactions WHERE id = ?", (existing["id"],))
    return False


def delete_comment_reaction(conn: sqlite3.Connection, reaction_id: str) -> None:
    cur = conn.execute("DELETE FROM comment_reactions WHERE id = ?", (reaction_id,))
    if cur.rowcount == 0:
        raise KeyError(reaction_id)


# ---------------------------------------------------------------------------
# Tasks (with dependency edges)
# ---------------------------------------------------------------------------

def list_tasks(
    conn: sqlite3.Connection,
    *,
    project_id: str | None = None,
    assignee_id: str | None = None,
    story_id: str | None = None,
    status: str | None = None,
    search: str | None = None,
) -> list[dict[str, Any]]:
    sql = "SELECT * FROM tasks"
    clauses: list[str] = []
    args: list[Any] = []
    if project_id is not None:
        clauses.append("project_id = ?")
        args.append(project_id)
    if assignee_id is not None:
        clauses.append("assignee_id = ?")
        args.append(assignee_id)
    if story_id is not None:
        clauses.append("story_id = ?")
        args.append(story_id)
    if status is not None:
        clauses.append("status = ?")
        args.append(status)
    if search:
        clauses.append("title LIKE ?")
        args.append(f"%{search}%")
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY created_at, id"
    return [_task(conn, row) for row in conn.execute(sql, args).fetchall()]


def get_task(conn: sqlite3.Connection, task_id: str) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return _task(conn, row) if row is not None else None


def _write_dependencies(conn: sqlite3.Connection, task_id: str, depends_on: list[str]) -> None:
    """Replace the dependency edges of a task. The no-cycle trigger and the
    self-dependency CHECK raise sqlite3.IntegrityError on violations."""
    conn.execute("DELETE FROM task_dependencies WHERE task_id = ?", (task_id,))
    for dep in depends_on:
        conn.execute(
            "INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (?, ?)",
            (task_id, dep),
        )


def _write_labels(conn: sqlite3.Connection, task_id: str, label_ids: list[str]) -> None:
    """Replace the task's label links. FK violations (unknown label ids)
    raise sqlite3.IntegrityError - the router pre-validates them as
    unknown_reference (422) before this runs."""
    conn.execute("DELETE FROM task_labels WHERE task_id = ?", (task_id,))
    for label_id in label_ids:
        conn.execute(
            "INSERT INTO task_labels (task_id, label_id) VALUES (?, ?)",
            (task_id, label_id),
        )


def insert_task(conn: sqlite3.Connection, d: dict[str, Any]) -> None:
    # status_changed_at is server-owned: a task enters its (initial) status at
    # creation, so it starts out equal to created_at.
    # estimated_effort_hours is initialized at creation (wire v1.3): the
    # payload value, or the 8h default the Pydantic model fills when absent.
    conn.execute(
        "INSERT INTO tasks (id, title, description, assignee_id, workspace_id, project_id, "
        "story_id, parent_id, status, priority, due_date, created_at, updated_at, "
        "status_changed_at, estimated_effort_hours) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (d["id"], d["title"], d["description"], d.get("assignee_id"),
         DEFAULT_WORKSPACE_ID, d["project_id"], d["story_id"],
         d.get("parent_id"), d["status"], d["priority"], d["due_date"], d["created_at"],
         d["updated_at"], d["created_at"], d.get("estimated_effort_hours", 8.0)),
    )
    _write_dependencies(conn, d["id"], d["depends_on"])
    _write_labels(conn, d["id"], d.get("label_ids", []))


def update_task(conn: sqlite3.Connection, task_id: str, d: dict[str, Any]) -> None:
    """Full-entity update including dependency replacement. Raises KeyError
    when the id is unknown; IntegrityError on cycle / self-dependency.

    ``status_changed_at`` is server-owned: rewritten to the service clock only
    when the status actually changed, otherwise the stored value is preserved
    (the client's echo of the field is never trusted)."""
    before = conn.execute(
        "SELECT status, status_changed_at FROM tasks WHERE id = ?", (task_id,)
    ).fetchone()
    if before is None:
        raise KeyError(task_id)
    status_changed_at = (
        _utcnow_z() if before["status"] != d["status"] else before["status_changed_at"]
    )
    cur = conn.execute(
        "UPDATE tasks SET title = ?, description = ?, assignee_id = ?, project_id = ?, "
        "story_id = ?, parent_id = ?, status = ?, priority = ?, due_date = ?, updated_at = ?, "
        "status_changed_at = ?, estimated_effort_hours = ? WHERE id = ?",
        (d["title"], d["description"], d.get("assignee_id"), d["project_id"], d["story_id"],
         d.get("parent_id"), d["status"], d["priority"], d["due_date"], d["updated_at"],
         status_changed_at, d.get("estimated_effort_hours", 8.0), task_id),
    )
    if cur.rowcount == 0:
        raise KeyError(task_id)
    _write_dependencies(conn, task_id, d["depends_on"])
    _write_labels(conn, task_id, d.get("label_ids", []))


def delete_task(conn: sqlite3.Connection, task_id: str) -> None:
    """Delete a task; its dependency edges disappear via ON DELETE CASCADE, its
    sub-tasks are orphaned to the top level (the self-FK's ON DELETE SET NULL is
    enforced here, since SQLite cannot attach the FK to an ALTER-added column),
    and its past activity events are purged (only the task_deleted tombstone the
    caller appends may outlive the task - see _purge_entity_events)."""
    conn.execute("UPDATE tasks SET parent_id = NULL WHERE parent_id = ?", (task_id,))
    cur = conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
    if cur.rowcount == 0:
        raise KeyError(task_id)
    _purge_entity_events(conn, "task", task_id)


def count_tasks_for(conn: sqlite3.Connection, column: str, entity_id: str) -> int:
    return conn.execute(
        f"SELECT COUNT(*) FROM tasks WHERE {column} = ?", (entity_id,)
    ).fetchone()[0]


# ---------------------------------------------------------------------------
# Activities
# ---------------------------------------------------------------------------

def list_activities(conn: sqlite3.Connection, limit: int = MAX_ACTIVITY_EVENTS) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT * FROM activities ORDER BY timestamp DESC, id DESC LIMIT ?", (limit,)
    ).fetchall()
    return [_activity(r) for r in rows]


def insert_activity(conn: sqlite3.Connection, d: dict[str, Any]) -> None:
    conn.execute(
        "INSERT INTO activities (id, type, entity_type, entity_id, entity_label, message, "
        "timestamp, workspace_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (d["id"], d["type"], d["entity_type"], d["entity_id"], d["entity_label"],
         d["message"], d["timestamp"], DEFAULT_WORKSPACE_ID),
    )
    # Keep only the most recent MAX_ACTIVITY_EVENTS (the app's standing cap).
    conn.execute(
        "DELETE FROM activities WHERE id NOT IN ("
        "  SELECT id FROM activities ORDER BY timestamp DESC, id DESC LIMIT ?"
        ")",
        (MAX_ACTIVITY_EVENTS,),
    )
