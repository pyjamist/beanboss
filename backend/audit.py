"""Append-only audit trail (User Login epic, task E39.5).

Implementation contract: ``docs/auth/AUDIT.md``. One row per mutation,
written **inside the mutation's own transaction**, so the audit row and the
data commit or roll back together (the repo's one-transaction-per-write
convention). The trail is separate from the capped activities feed: no cap,
no API, no UI - it exists so point-in-time "who changed what" questions are
answerable with SQL (AUDIT.md §6).

Granularity (AUDIT.md §2):

- **create** -> ``changes`` NULL (the row is the record),
- **update** -> a JSON array of field-level diffs, only fields that actually
  changed (:func:`diff_fields`),
- **delete** -> the full-row snapshot (:func:`snapshot`),
- **auth/workspace events** -> action-specific payloads (AUDIT.md §4).

There is no UPDATE or DELETE code path for ``audit_events`` anywhere in the
application; the test fixture's ``wipe_all`` is the only exception.
"""
from __future__ import annotations

import json
import sqlite3
import uuid
from typing import Any, Iterable, Mapping

from .events import utcnow_z

#: Bookkeeping fields excluded from update diffs: the service stamps them on
#: every write, so a diff would carry them on every row without saying
#: anything about what the actor changed.
DEFAULT_DIFF_IGNORE: tuple[str, ...] = ("updated_at", "status_changed_at")
"""Bookkeeping the SERVICE stamps, excluded from update diffs.

``updated_at`` rides on every write; ``status_changed_at`` mirrors ``status``
(the service re-stamps it exactly when the status changes, and ``status`` is
in the diff). Neither says anything about what the actor changed, so
including them would put noise in every "who changed what" row.
"""


def insert_audit(
    conn: sqlite3.Connection,
    *,
    actor_id: str | None,
    action: str,
    workspace_id: str | None = None,
    entity_type: str | None = None,
    entity_id: str | None = None,
    changes: Any = None,
) -> str:
    """Write one audit row on ``conn`` and return its id.

    The caller owns the transaction (``with conn:`` around the mutation plus
    this call) - this function never commits on its own, so a failed mutation
    leaves no audit row behind.
    """
    audit_id = f"audit-{uuid.uuid4()}"
    payload = None if changes is None else json.dumps(changes, ensure_ascii=False)
    conn.execute(
        "INSERT INTO audit_events (id, actor_id, workspace_id, action, entity_type,"
        " entity_id, changes, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (
            audit_id,
            actor_id,
            workspace_id,
            action,
            entity_type,
            entity_id,
            payload,
            utcnow_z(),
        ),
    )
    return audit_id


def diff_fields(
    before: Mapping[str, Any],
    after: Mapping[str, Any],
    *,
    ignore: Iterable[str] = DEFAULT_DIFF_IGNORE,
) -> list[dict[str, Any]]:
    """Field-level diffs between a stored row and an incoming document.

    Order follows ``after`` (the incoming document), then any field that
    ``before`` had and ``after`` dropped. Only fields whose value actually
    changed are reported - an update that changes nothing yields ``[]``
    (AUDIT.md §8 pins that).
    """
    skip = set(ignore)
    diffs: list[dict[str, Any]] = []
    seen: set[str] = set()
    for source in (after, before):
        for field in source:
            if field in skip or field in seen:
                continue
            seen.add(field)
            old = before.get(field)
            new = after.get(field)
            if old != new:
                diffs.append({"field": field, "before": old, "after": new})
    return diffs


def snapshot(row: Any) -> list[dict[str, Any]]:
    """The delete payload: every column of the deleted row as a diff-shaped
    entry (``before`` = the value, ``after`` = None), so one ``json_each``
    query reads creates, updates, and deletes alike.

    Accepts a mapping or a raw ``sqlite3.Row`` - the routers read some rows
    straight off the cursor (``dict(row)`` normalizes both).
    """
    return [
        {"field": field, "before": value, "after": None}
        for field, value in dict(row).items()
    ]