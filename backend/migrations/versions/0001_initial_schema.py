"""Initial relational schema.

Revision ID: 0001
Revises:
Create Date: 2026-11-21

The DDL below mirrors ``src/lib/persistence/schema.sql`` (kept in sync by
review; the standalone harness ``tests/test_sqlite_schema.py`` exercises the
same file directly). It enforces the wire contract at the database level:
primary keys + id prefixes, foreign keys with the app's ON DELETE semantics,
NOT NULL for required fields, CHECK constraints for enums/ranges/lengths,
and the acyclic dependsOn rule (self-dependency CHECK + cycle trigger).
"""
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

DDL = """CREATE TABLE teams (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'team-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE owners (
  id         TEXT PRIMARY KEY CHECK (id GLOB 'owner-*'),
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  -- Required link; a team cannot be deleted while it still has owners.
  team_id    TEXT NOT NULL REFERENCES teams (id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE projects (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'project-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  status      TEXT NOT NULL
    CHECK (status IN ('active', 'planning', 'on_hold', 'completed')),
  progress    INTEGER NOT NULL CHECK (progress BETWEEN 0 AND 100),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE stories (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'story-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  progress    INTEGER NOT NULL CHECK (progress BETWEEN 0 AND 100),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE tasks (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'task-*'),
  title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  -- Required ownership (wire: owner_id is required); an owner cannot be
  -- deleted while they still own tasks.
  owner_id    TEXT NOT NULL REFERENCES owners (id) ON DELETE RESTRICT,
  -- Nullable links (wire: project_id / story_id nullable); the task keeps
  -- existing and loses its link when the referenced entity is deleted.
  project_id  TEXT REFERENCES projects (id) ON DELETE SET NULL,
  story_id    TEXT REFERENCES stories (id) ON DELETE SET NULL,
  status      TEXT NOT NULL CHECK (status IN ('todo', 'in_progress', 'paused', 'done')),
  priority    TEXT NOT NULL CHECK (priority IN ('low', 'medium', 'high')),
  -- Shape (YYYY-MM-DD) + a real calendar date. The `IS NOT NULL` guard keeps
  -- the check NULL-safe: date() returns NULL for out-of-range values (e.g.
  -- month 13), which a bare equality would otherwise treat as "not false".
  due_date    TEXT NOT NULL
    CHECK (
      due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND date(due_date) IS NOT NULL
      AND due_date = date(due_date)
    ),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Dependency edges: task_id depends on depends_on_id.
--   * composite PRIMARY KEY  -> unique, no duplicate edges
--   * CHECK                   -> no self-dependency
--   * CASCADE                 -> an edge disappears when either endpoint is deleted
CREATE TABLE task_dependencies (
  task_id       TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  depends_on_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id),
  CHECK (task_id <> depends_on_id)
);

-- Activity feed. References are intentionally denormalized (no foreign keys)
-- so the timeline stays meaningful after the referenced entity is deleted
-- (wire contract §3.2).
CREATE TABLE activities (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL
    CHECK (type IN (
      'task_created', 'task_updated', 'task_status_changed', 'task_deleted',
      'project_created', 'project_updated', 'project_deleted',
      'story_created', 'story_updated', 'story_deleted',
      'team_created', 'team_updated', 'team_deleted',
      'owner_created', 'owner_updated', 'owner_deleted',
      'system')),
  entity_type  TEXT
    CHECK (entity_type IN ('task', 'project', 'story', 'team', 'owner')
      OR entity_type IS NULL),
  entity_id    TEXT,
  entity_label TEXT
    CHECK (entity_label IS NULL OR length(entity_label) <= 120),
  message      TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 300),
  timestamp    TEXT NOT NULL
);

-- Reject any dependency edge that would create a cycle. Adding the edge
-- (NEW.task_id -> NEW.depends_on_id) is a cycle exactly when NEW.task_id is
-- already reachable from NEW.depends_on_id by following depends-on edges.
-- (A direct self-loop is already rejected by the CHECK on the table.)
CREATE TRIGGER task_dependencies_no_cycle
BEFORE INSERT ON task_dependencies
WHEN EXISTS (
  WITH RECURSIVE reach (cur) AS (
    SELECT NEW.depends_on_id
    UNION
    SELECT td.depends_on_id
    FROM task_dependencies td
    JOIN reach ON td.task_id = reach.cur
  )
  SELECT 1 FROM reach WHERE cur = NEW.task_id
)
BEGIN
  SELECT RAISE(ABORT, 'dependency cycle is not allowed');
END;

-- Indexes for the app's common read paths.
CREATE INDEX idx_owners_team          ON owners (team_id);
CREATE INDEX idx_tasks_project        ON tasks (project_id);
CREATE INDEX idx_tasks_owner          ON tasks (owner_id);
CREATE INDEX idx_tasks_story          ON tasks (story_id);
CREATE INDEX idx_tasks_status         ON tasks (status);
CREATE INDEX idx_tasks_project_status ON tasks (project_id, status);
CREATE INDEX idx_tasks_due            ON tasks (due_date);
CREATE INDEX idx_dependencies_from    ON task_dependencies (depends_on_id);
CREATE INDEX idx_activities_time      ON activities (timestamp);"""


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
DROP TRIGGER IF EXISTS task_dependencies_no_cycle;
DROP INDEX IF EXISTS idx_activities_time;
DROP INDEX IF EXISTS idx_dependencies_from;
DROP INDEX IF EXISTS idx_tasks_due;
DROP INDEX IF EXISTS idx_tasks_project_status;
DROP INDEX IF EXISTS idx_tasks_status;
DROP INDEX IF EXISTS idx_tasks_story;
DROP INDEX IF EXISTS idx_tasks_owner;
DROP INDEX IF EXISTS idx_tasks_project;
DROP INDEX IF EXISTS idx_owners_team;
DROP TABLE IF EXISTS activities;
DROP TABLE IF EXISTS task_dependencies;
DROP TABLE IF EXISTS tasks;
DROP TABLE IF EXISTS stories;
DROP TABLE IF EXISTS projects;
DROP TABLE IF EXISTS owners;
DROP TABLE IF EXISTS teams;
"""
    )
