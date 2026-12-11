"""Time-in-status (wire v1.1): tasks.status_changed_at.

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-28

Additive-only (docs/ui-redesign decision D-E12): one NOT NULL column on
``tasks`` recording when the task last entered its current status. The value
is server-owned: ``insert_task`` sets it to ``created_at``, and
``update_task`` rewrites it (to the service clock) exactly when the status
changed — non-status updates preserve the stored value, so the column is the
source for the "time in status" display (E14.2).

The backfill approximates history from the activity feed: the latest
``task_status_changed`` event for the task, else its creation time. Every
write path routes through ``update_task`` going forward, so the column is
exact from this migration onward. (The 50-event activity cap can only make a
very old value *older than reality*, never newer.)

SQLite requires a default to add a NOT NULL column to a non-empty table; the
``DEFAULT ''`` is a backfill artifact — the backfill immediately gives every
row a real value and the repository layer always writes the column
explicitly, so no read path can ever see ''. (The fresh schema in
``src/lib/persistence/schema.sql`` declares the column without a default.)
"""
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None

DDL = """
ALTER TABLE tasks ADD COLUMN status_changed_at TEXT NOT NULL DEFAULT '';

UPDATE tasks SET status_changed_at = COALESCE(
  (SELECT MAX(a.timestamp) FROM activities a
   WHERE a.type = 'task_status_changed' AND a.entity_id = tasks.id),
  tasks.created_at);
"""


def _script(sql: str) -> None:
    """Run a multi-statement SQL script via the raw sqlite3 connection."""
    raw = op.get_bind().connection.dbapi_connection
    raw.executescript(sql)
    raw.commit()


def upgrade() -> None:
    _script(DDL)


def downgrade() -> None:
    _script("ALTER TABLE tasks DROP COLUMN status_changed_at;")
