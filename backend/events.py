"""Activity-feed generation - the service layer owns the feed.

Every mutating endpoint appends the same events (and worded messages) the
browser used to create locally, so the timeline is identical to the old
localStorage behavior. Ids follow the client convention (``activity-<uuid>``);
timestamps are second-precision UTC per the wire contract.
"""
from __future__ import annotations

import sqlite3
import uuid
from datetime import datetime, timezone

from backend import database


def utcnow_z() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def make_event(
    conn: sqlite3.Connection,
    event_type: str,
    message: str,
    entity_type: str | None = None,
    entity_id: str | None = None,
    entity_label: str | None = None,
) -> None:
    """Append one event (and enforce the 50-event cap). The caller's
    transaction commits it together with the mutation."""
    database.insert_activity(
        conn,
        {
            "id": f"activity-{uuid.uuid4()}",
            "type": event_type,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "entity_label": entity_label,
            "message": message,
            "timestamp": utcnow_z(),
        },
    )


def status_change_message(title: str, status: str) -> str:
    """Mirrors the client's statusChangeMessage: 'marked as Done' for done,
    'moved to <Label>' otherwise."""
    labels = {"todo": "Todo", "in_progress": "In Progress", "paused": "Paused", "done": "Done"}
    change = "marked as Done" if status == "done" else f"moved to {labels[status]}"
    return f"Task “{title}” {change}"
