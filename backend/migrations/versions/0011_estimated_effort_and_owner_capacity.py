"""Planning effort (wire v1.3): tasks.estimated_effort_hours +
owners.capacity_hours_per_day.

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-08

Additive-only: two NOT NULL REAL columns, both defaulting to 8 (one workday),
so every existing row is backfilled to the 8h convention by the default
itself — no separate UPDATE pass is needed (there is no historical signal
for either value; the activity feed never recorded effort or capacity).

- ``tasks.estimated_effort_hours`` — the task's planning estimate in hours,
  initialized at creation (insert_task writes the payload value, else the
  model's 8h default) and edited through the task forms. The timeline's
  hollow duration bar scales from it: workdays = hours / the owner's
  capacity.
- ``owners.capacity_hours_per_day`` — the person's effective working hours
  per day, set when the owner is created/edited (default 8). Consumed by
  the same timeline conversion and by the dashboard's unused-capacity
  metric (roster x per-person capacity x window).

Both columns carry CHECK (> 0) so a 0/negative value can never be stored,
matching the Pydantic gt=0 (capacity is additionally le=24 — a day has 24h).
SQLite allows a CHECK on an ALTER-added column as long as the column has a
non-NULL default, which both do. (The fresh schema in
``src/lib/persistence/schema.sql`` declares the columns with the same
defaults + checks, so both build paths end up identical.)
"""
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

DDL = """
ALTER TABLE tasks ADD COLUMN estimated_effort_hours REAL NOT NULL DEFAULT 8
  CHECK (estimated_effort_hours > 0);

ALTER TABLE owners ADD COLUMN capacity_hours_per_day REAL NOT NULL DEFAULT 8
  CHECK (capacity_hours_per_day > 0 AND capacity_hours_per_day <= 24);
"""


def _script(sql: str) -> None:
    """Run a multi-statement SQL script via the raw sqlite3 connection."""
    raw = op.get_bind().connection.dbapi_connection
    raw.executescript(sql)
    raw.commit()


def upgrade() -> None:
    _script(DDL)


def downgrade() -> None:
    _script(
        "ALTER TABLE owners DROP COLUMN capacity_hours_per_day;\n"
        "ALTER TABLE tasks DROP COLUMN estimated_effort_hours;\n"
    )
