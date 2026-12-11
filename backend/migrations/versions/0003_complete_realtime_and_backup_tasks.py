"""Complete the realtime and backup tasks (re-baseline of the initial workspace).

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-22

A deliberate re-baseline of the recorded initial workspace (see
docs/DB_DESIGN.md, section 7): the two remaining open Tech Enablements
tasks — real-time cross-client updates (SSE) and scheduled backups with a
verified one-click restore — were implemented and are now Done, with the
measured test metrics recorded in their descriptions. Project and story
progress move to 100 and the two completion events are appended to the
activity feed (40 -> 42 rows, still under the 50-event cap).
"""
from __future__ import annotations

import importlib.util
import os

from alembic import op
from sqlalchemy import text

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

REALTIME_DONE_AT = "2026-11-22T17:30:00Z"
BACKUP_DONE_AT = "2026-11-22T17:45:00Z"

REALTIME_DESCRIPTION = """Push workspace changes to every open client so the dashboard, board, and task lists update live without a manual refresh.

Why: realtime collaboration is a capability Taiga.io ships; matching and then exceeding it is part of the bar we are setting.

Definition of done:
- A realtime channel (WebSocket or server-sent events) that broadcasts workspace changes from the server to connected clients.
- Every open client applies incoming changes to its store and re-renders the affected views.

Acceptance Criteria:
- Editing a task in one tab reflects in another tab within about one second.
- A client that disconnects and reconnects resyncs to the current state.
- A burst of rapid changes leaves all clients consistent, with no lost or duplicated updates.

Test coverage (measured this session):
- backend/tests/test_realtime.py — 4/4 PASS against a live uvicorn server (the TestClient cannot hold an open SSE stream): a broadcast reaches every subscriber and stops after unsubscribe; /events delivers workspace_changed with the handshake framing; keepalives keep an idle stream open; a real task mutation through the API reaches a connected subscriber.
- node e2e/e2e.js — new cross-tab checks: a burst of tasks created by a second client appears in an open tab without reload; while the tab is offline, a further change does not appear; when connectivity returns the store's online handler resyncs to the current state (EventSource auto-reconnect covers a truly dropped stream) — no manual reload anywhere.
- npm run test:api — 52/52 PASS (API, observability, config, backups, and realtime suites: no regressions).
- npx tsc --noEmit, npm run lint, and npm run build clean.
Files: backend/realtime.py, backend/routers/events.py, backend/api.py, src/lib/store.ts (SSE listener + online resync), backend/tests/test_realtime.py, e2e/e2e.js."""

BACKUP_DESCRIPTION = """On top of the durable database, keep JSON export working against the DB and add on-demand plus scheduled backups with a verified one-click restore.

Why: a real database raises the stakes for data safety; reliable backup and restore are how we beat Taiga.io on trust, not just scale.

Definition of done:
- Backup and restore commands implemented against the SQLite database.
- JSON export still produces a valid 1.0 workspace document, now sourced from the database.
- A restore is verified (row-count or checksum comparison) before it is committed.

Acceptance Criteria:
- A backup taken at time T restores a corrupted or deleted database back to state T.
- A restore that fails verification leaves the database unchanged.
- The exported document passes the wire schema (python3 -m schema validate).

Test coverage (measured this session):
- backend/tests/test_backups.py — 7/7 PASS: create + list newest-first + delete; snapshot name validation; a restore round-trip (writes made after the backup are rolled back to state T); restoring a corrupt snapshot is refused (409) and the live database is left unchanged; an unknown backup is 404; retention prunes beyond the configured count.
- npm run test:api — 52/52 PASS, incl. the export test that re-validates the downloaded document against the 1.0 wire contract.
- node e2e/e2e.js — full suite PASS against the real service (export still downloads a valid workspace document; no regressions).
Files: backend/backups.py, backend/routers/backups.py, backend/config.yaml (backup.interval_minutes, backup.retention), backend/api.py (scheduled loop), backend/tests/test_backups.py."""


def _initial_data() -> dict:
    """The 0002-recorded rows, loaded verbatim (used by the downgrade)."""
    path = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "0002_initial_workspace_data.py"
    )
    spec = importlib.util.spec_from_file_location("_devpulse_0002", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.DATA


def upgrade() -> None:
    conn = op.get_bind()
    conn.execute(
        text(
            "UPDATE tasks SET status = 'done', description = :d, updated_at = :u "
            "WHERE id = 'task-realtime-updates'"
        ),
        {"d": REALTIME_DESCRIPTION, "u": REALTIME_DONE_AT},
    )
    conn.execute(
        text(
            "UPDATE tasks SET status = 'done', description = :d, updated_at = :u "
            "WHERE id = 'task-backup-restore'"
        ),
        {"d": BACKUP_DESCRIPTION, "u": BACKUP_DONE_AT},
    )
    conn.execute(
        text(
            "UPDATE projects SET progress = 100, updated_at = :u "
            "WHERE id = 'project-beanboss-self'"
        ),
        {"u": BACKUP_DONE_AT},
    )
    conn.execute(
        text(
            "UPDATE stories SET progress = 100, updated_at = :u "
            "WHERE id = 'story-tech-enablements'"
        ),
        {"u": BACKUP_DONE_AT},
    )
    conn.execute(
        text(
            "INSERT INTO activities (id, type, entity_type, entity_id, entity_label, "
            "message, timestamp) VALUES ("
            "'activity-realtime-done', 'task_status_changed', 'task', "
            "'task-realtime-updates', 'Add real-time cross-client updates', "
            "'Task “Add real-time cross-client updates” marked as Done', "
            "'2026-11-22T17:30:00Z')"
        )
    )
    conn.execute(
        text(
            "INSERT INTO activities (id, type, entity_type, entity_id, entity_label, "
            "message, timestamp) VALUES ("
            "'activity-backup-done', 'task_status_changed', 'task', "
            "'task-backup-restore', 'Add scheduled backups and one-click restore', "
            "'Task “Add scheduled backups and one-click restore” marked as Done', "
            "'2026-11-22T17:45:00Z')"
        )
    )


def downgrade() -> None:
    conn = op.get_bind()
    data = _initial_data()
    by_id = {row["id"]: row for row in data["tasks"]}
    for task_id in ("task-realtime-updates", "task-backup-restore"):
        original = by_id[task_id]
        conn.execute(
            text(
                "UPDATE tasks SET status = :s, description = :d, updated_at = :u "
                f"WHERE id = '{task_id}'"
            ),
            {"s": original["status"], "d": original["description"], "u": original["updated_at"]},
        )
    conn.execute(
        text(
            "DELETE FROM activities WHERE id IN "
            "('activity-realtime-done', 'activity-backup-done')"
        )
    )
    project = next(r for r in data["projects"] if r["id"] == "project-beanboss-self")
    conn.execute(
        text(
            "UPDATE projects SET progress = :p, updated_at = :u "
            "WHERE id = 'project-beanboss-self'"
        ),
        {"p": project["progress"], "u": project["updated_at"]},
    )
    story = next(r for r in data["stories"] if r["id"] == "story-tech-enablements")
    conn.execute(
        text(
            "UPDATE stories SET progress = :p, updated_at = :u "
            "WHERE id = 'story-tech-enablements'"
        ),
        {"p": story["progress"], "u": story["updated_at"]},
    )