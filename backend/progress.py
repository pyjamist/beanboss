"""Derived-progress business rule (port of src/lib/derived-progress.ts).

Projects and stories that have at least one linked task have their progress
recomputed to the percentage of linked tasks that are Done. Entities without
linked tasks keep their stored (manual) progress. Only entities whose value
actually changes are written (and their updated_at bumped).

Called inside the same transaction as the task mutation, on the same
connection, so the sync is atomic with the change that triggered it.
"""
from __future__ import annotations

import math
import sqlite3

from backend.events import utcnow_z


def _js_round(x: float) -> int:
    """Match JavaScript's Math.round (half rounds toward +infinity)."""
    return math.floor(x + 0.5)


def sync_project_progress(conn: sqlite3.Connection) -> None:
    _sync(conn, "projects", "project_id")


def sync_story_progress(conn: sqlite3.Connection) -> None:
    _sync(conn, "stories", "story_id")


def _sync(conn: sqlite3.Connection, table: str, task_ref_column: str) -> None:
    stats: dict[str, list[int]] = {}
    for row in conn.execute(
        f"SELECT {task_ref_column} AS ref, status FROM tasks"
    ).fetchall():
        ref = row["ref"]
        if ref is None:
            continue
        entry = stats.setdefault(ref, [0, 0])
        entry[0] += 1
        if row["status"] == "done":
            entry[1] += 1
    now = utcnow_z()
    for ref, (total, done) in stats.items():
        progress = _js_round((done / total) * 100)
        conn.execute(
            f"UPDATE {table} SET progress = ?, updated_at = ? WHERE id = ? AND progress != ?",
            (progress, now, ref, progress),
        )
