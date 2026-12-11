"""Labels (wire v1.1): tag rows plus the task<->label join.

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-27

Additive-only (docs/ui-redesign decision D-E12): two new tables, no changes
to existing columns or rows. ``labels.name`` is unique case-insensitively
(the workspace document enforces the same rule); both join FKs cascade so a
label or a task disappears cleanly without orphans. The DDL mirrors
``src/lib/persistence/schema.sql``.
"""
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None

DDL = """CREATE TABLE labels (
  id    TEXT PRIMARY KEY CHECK (id GLOB 'label-*'),
  name  TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(name) BETWEEN 1 AND 24),
  -- Lowercase #rrggbb hex (the workspace document enforces the same pattern).
  color TEXT NOT NULL
    CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]')
);

-- Task<->label edges: unique (composite PRIMARY KEY); both endpoints cascade
-- (a task loses its labels when it is deleted; a label unlinks when deleted).
CREATE TABLE task_labels (
  task_id  TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES labels (id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, label_id)
);

CREATE INDEX idx_task_labels_label ON task_labels (label_id);"""


def _script(sql: str) -> None:
    """Run a multi-statement SQL script via the raw sqlite3 connection."""
    raw = op.get_bind().connection.dbapi_connection
    raw.executescript(sql)
    raw.commit()


def upgrade() -> None:
    _script(DDL)


def downgrade() -> None:
    _script(
        """
DROP INDEX IF EXISTS idx_task_labels_label;
DROP TABLE IF EXISTS task_labels;
DROP TABLE IF EXISTS labels;
"""
    )