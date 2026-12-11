"""Backlog defaults + required Project/Story (wire v1.2).

Revision ID: 0009
Revises: 0008
Create Date: 2026-11-30

User decision (feedback batch 3, docs/ui-redesign D-E20): every task belongs
to exactly one project and exactly one story. This migration:

1. Creates the default "Backlog" project (project-backlog) and story
   (story-backlog) with deterministic timestamps (INSERT OR IGNORE:
   idempotent).
2. Backfills every task with a NULL project_id / story_id onto the defaults.
3. Rebuilds ``tasks`` so project_id / story_id are NOT NULL with
   ON DELETE RESTRICT (SQLite table rebuild: every other column, CHECK and
   the parent triggers are preserved verbatim; the child tables keep their
   FK clauses, which re-target the rebuilt table by name).
4. Recomputes the Backlog project's and story's progress with the same
   derived rule as backend/progress.py (percentage of linked done tasks,
   JS rounding, only when at least one task is linked).

Fresh and migrated databases end up identical: the fresh schema
(src/lib/persistence/schema.sql) declares the NOT NULL RESTRICT columns
directly, and the one null-link seeded by migration 0002 is backfilled here
exactly as it is in the live database.
"""
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None

TS = "2026-11-30T00:00:00Z"

BACKLOG_ENTITIES = f"""
INSERT OR IGNORE INTO projects (id, name, description, status, progress, created_at, updated_at)
VALUES ('project-backlog', 'Backlog',
        'Default project: tasks without a project land here.',
        'active', 0, '{TS}', '{TS}');
INSERT OR IGNORE INTO stories (id, name, description, progress, created_at, updated_at)
VALUES ('story-backlog', 'Backlog',
        'Default story: tasks without a story land here.',
        0, '{TS}', '{TS}');
"""

BACKFILL = """
UPDATE tasks SET project_id = 'project-backlog' WHERE project_id IS NULL;
UPDATE tasks SET story_id = 'story-backlog' WHERE story_id IS NULL;
"""

TRIGGERS = """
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

INDEXES = """
CREATE INDEX idx_tasks_project        ON tasks (project_id);
CREATE INDEX idx_tasks_owner          ON tasks (owner_id);
CREATE INDEX idx_tasks_story          ON tasks (story_id);
CREATE INDEX idx_tasks_status         ON tasks (status);
CREATE INDEX idx_tasks_project_status ON tasks (project_id, status);
CREATE INDEX idx_tasks_due            ON tasks (due_date);
CREATE INDEX idx_tasks_parent         ON tasks (parent_id);
"""


def _tasks_ddl(link_cols: str) -> str:
    """The tasks table DDL with the given project/story column definitions."""
    return f"""
CREATE TABLE tasks_new (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'task-*'),
  title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  -- Required ownership (wire: owner_id is required); an owner cannot be
  -- deleted while they still own tasks.
  owner_id    TEXT NOT NULL REFERENCES owners (id) ON DELETE RESTRICT,
{link_cols}
  -- Nullable self-FK (wire v1.1): this task's parent. The tree is
  -- self-parent-free and acyclic (triggers below); ON DELETE SET NULL is
  -- enforced in the repository layer (deleting a parent orphans its
  -- children to the top level), so the column carries no DB-level FK.
  parent_id   TEXT,
  status      TEXT NOT NULL CHECK (status IN ('todo', 'in_progress', 'paused', 'done')),
  priority    TEXT NOT NULL CHECK (priority IN ('low', 'medium', 'high')),
  due_date    TEXT NOT NULL
    CHECK (
      due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND date(due_date) IS NOT NULL
      AND due_date = date(due_date)
    ),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  status_changed_at TEXT NOT NULL
);
"""


def _rebuild(link_cols: str) -> str:
    """The SQLite table rebuild of tasks around the given link column defs."""
    return f"""
{_tasks_ddl(link_cols)}
INSERT INTO tasks_new (id, title, description, owner_id, project_id, story_id,
                       parent_id, status, priority, due_date, created_at,
                       updated_at, status_changed_at)
SELECT id, title, description, owner_id, project_id, story_id, parent_id,
       status, priority, due_date, created_at, updated_at, status_changed_at
FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;

{TRIGGERS}
{INDEXES}
"""


REQUIRED_LINKS = """
  -- Required links (wire v1.2): every task belongs to exactly one project
  -- and one story; the default "Backlog" project/story are the fallback.
  -- A project/story with linked tasks cannot be deleted (RESTRICT).
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  story_id    TEXT NOT NULL REFERENCES stories (id) ON DELETE RESTRICT,"""

NULLABLE_LINKS = """
  -- Nullable links (wire: project_id / story_id nullable); the task keeps
  -- existing and loses its link when the referenced entity is deleted.
  project_id  TEXT REFERENCES projects (id) ON DELETE SET NULL,
  story_id    TEXT REFERENCES stories (id) ON DELETE SET NULL,"""

RECOMPUTE = """
-- Derived progress (backend/progress.py): percentage of linked done tasks,
-- JS rounding = FLOOR(x + 0.5); only when at least one task is linked, so
-- an empty Backlog project keeps its manual progress (0).
UPDATE projects SET progress = (
  SELECT FLOOR(100.0 * SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END)
                 / COUNT(*) + 0.5)
  FROM tasks t WHERE t.project_id = projects.id
) WHERE id = 'project-backlog'
  AND EXISTS (SELECT 1 FROM tasks WHERE project_id = 'project-backlog');
UPDATE stories SET progress = (
  SELECT FLOOR(100.0 * SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END)
                 / COUNT(*) + 0.5)
  FROM tasks t WHERE t.story_id = stories.id
) WHERE id = 'story-backlog'
  AND EXISTS (SELECT 1 FROM tasks WHERE story_id = 'story-backlog');
"""


def _script(sql: str) -> None:
    """Run a multi-statement SQL script via the raw sqlite3 connection."""
    raw = op.get_bind().connection.dbapi_connection
    raw.executescript(sql)
    raw.commit()


def _raw() -> "sqlite3.Connection":
    """The bare sqlite3 connection behind the alembic bind."""
    return op.get_bind().connection.dbapi_connection


def upgrade() -> None:
    # 1. Backlog entities + backfill: plain INSERT/UPDATE — safe under any
    #    FK state, and the backfill must precede the rebuild (the new
    #    columns are NOT NULL).
    _script(BACKLOG_ENTITIES + BACKFILL)

    # 2. The table rebuild must not fire FK actions: with foreign_keys=ON,
    #    DROP TABLE tasks performs an implicit DELETE, and the child tables'
    #    cascade actions (task_dependencies, task_comments, task_labels)
    #    would wipe their rows. Disabling enforcement for the rebuild makes
    #    the DROP a pure DDL operation; the child tables keep their FK
    #    clauses, which re-target the rebuilt table by name.
    raw = _raw()
    raw.commit()  # PRAGMA foreign_keys needs no active transaction
    fk_before = raw.execute("PRAGMA foreign_keys").fetchone()[0]
    if fk_before:
        raw.execute("PRAGMA foreign_keys=OFF")
    try:
        _script(_rebuild(REQUIRED_LINKS))
    finally:
        if fk_before:
            raw.execute("PRAGMA foreign_keys=ON")

    # 3. Derived progress for the Backlog pair (no-op when unlinked).
    _script(RECOMPUTE)


def downgrade() -> None:
    # Rebuild tasks with the pre-0009 nullable links (SET NULL). The Backlog
    # project/story rows stay: deleting them would orphan the backfilled
    # tasks, and downgrade is a dev-only escape hatch, not a data migration.
    _script(_rebuild(NULLABLE_LINKS))

