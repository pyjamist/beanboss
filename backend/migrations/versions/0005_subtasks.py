"""Sub-tasks (wire v1.1): an optional parent task per task (a tree).

Revision ID: 0005
Revises: 0004
Create Date: 2026-11-27

Additive-only (docs/ui-redesign decision D-E12): one nullable self-FK column
(``tasks.parent_id``), an index, and two DDL triggers that keep the tree
self-parent-free and acyclic at any depth — mirroring ``task_dependencies``
and ``src/lib/persistence/schema.sql``. No existing column or row changes;
every pre-existing task reads back with ``parent_id IS NULL``.

SQLite cannot attach a foreign key (or inline CHECK) to a column added with
``ALTER TABLE ... ADD COLUMN``, so ``ON DELETE SET NULL`` is enforced in the
repository layer instead (``delete_task`` clears its children's ``parent_id``
before removing the parent, orphaning them to the top level). The triggers
below are the DDL backstop (defense-in-depth, exercised by
``tests/test_sqlite_schema.py`` on the fresh schema). The fresh schema and the
migrated schema end up behaviorally identical.
"""
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

DDL = """
ALTER TABLE tasks ADD COLUMN parent_id TEXT;

CREATE INDEX idx_tasks_parent ON tasks (parent_id);

CREATE TRIGGER tasks_parent_no_self
BEFORE INSERT ON tasks
WHEN NEW.parent_id IS NOT NULL AND NEW.parent_id = NEW.id
BEGIN
  SELECT RAISE(ABORT, 'a task cannot be its own parent');
END;

CREATE TRIGGER tasks_parent_no_cycle
BEFORE UPDATE OF parent_id ON tasks
WHEN NEW.parent_id IS NOT NULL AND (
  NEW.parent_id = NEW.id
  OR EXISTS (
    WITH RECURSIVE reach (cur) AS (
      SELECT NEW.parent_id
      UNION
      SELECT t.parent_id
      FROM tasks t JOIN reach ON t.id = reach.cur
      WHERE t.parent_id IS NOT NULL
    )
    SELECT 1 FROM reach WHERE cur = NEW.id
  )
)
BEGIN
  SELECT RAISE(ABORT, 'parent cycle is not allowed');
END;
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
        """
DROP TRIGGER IF EXISTS tasks_parent_no_cycle;
DROP TRIGGER IF EXISTS tasks_parent_no_self;
DROP INDEX IF EXISTS idx_tasks_parent;
ALTER TABLE tasks DROP COLUMN parent_id;
"""
    )
