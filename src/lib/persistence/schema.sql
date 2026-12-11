-- ==========================================================================
-- BeanBoss relational (SQLite) schema
--
-- Design artifact for the local persistence layer (Tech Enablements story).
-- It is the relational projection of the wire contract in schema/models.py
-- (docs/DATA_MODEL_DESIGN.md §3–§4) and the mapping documented in
-- docs/DATA_MODEL_DESIGN.md §10 and docs/DB_DESIGN.md.
--
-- What the DDL enforces (and tests/test_sqlite_schema.py verifies):
--   * primary keys + id prefix (GLOB)
--   * foreign keys with the same ON DELETE semantics as the app
--   * NOT NULL for every required wire field (the task assignee is the one
--     nullable reference - wire v1.4, D5; everything else stays required)
--   * CHECK constraints for every enum, numeric range, and length
--   * the acyclic dependsOn rule (self-dependency CHECK + cycle trigger)
--   * the sub-task parent tree (no self-parent, acyclic at any depth - trigger)
--   * workspace scoping (wire v1.4, tenancy): every tenant row carries
--     workspace_id NOT NULL (migration 0013)
--
-- What is enforced at the repository layer instead (docs/DB_DESIGN.md §5):
--   * the exact id charset  ^<prefix>-[a-z0-9-]+$  (SQLite GLOB is weaker)
--   * strict ISO-8601 UTC 'Z' timestamps
--   (The composite PRIMARY KEY on task_dependencies already prevents
--   duplicate dependency edges, matching the wire's "unique" rule.)
-- ==========================================================================
PRAGMA foreign_keys = ON;

-- Workspace scope (wire v1.4, tenancy - migration 0013): every tenant row
-- belongs to exactly one workspace; deleting a workspace cascades its data.
CREATE TABLE teams (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'team-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Members (wire v1.4; rebuilt from owners by migration 0013 - the Owner
-- entity is fully deprecated, docs/auth/TERMINOLOGY.md). A Member is a person
-- IN the workspace: workspace-scoped, with a per-workspace role and an
-- optional link to a login account (auth domain - accounts live outside the
-- workspace document).
CREATE TABLE members (
  id         TEXT PRIMARY KEY CHECK (id GLOB 'member-*'),
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('manager', 'developer')),
  -- Nullable (a member without an account cannot log in); UNIQUE: at most
  -- one member per account. Deleting an account unlinks it (SET NULL); it
  -- never deletes the member.
  account_id TEXT UNIQUE REFERENCES accounts (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Effective working hours per day (wire v1.3, migration 0011): the
  -- person's planning capacity consumed by the timeline's estimated
  -- duration bars and the unused-capacity metric. A day cannot exceed 24h.
  capacity_hours_per_day REAL NOT NULL DEFAULT 8
    CHECK (capacity_hours_per_day > 0 AND capacity_hours_per_day <= 24)
);

-- Team membership (wire v1.4, D6): many-to-many - a Team has 0+ Members, a
-- Member has 0+ Teams. The composite PRIMARY KEY is unique and prevents
-- duplicate edges; both endpoints cascade.
CREATE TABLE member_teams (
  member_id TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
  team_id   TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  PRIMARY KEY (member_id, team_id)
);

CREATE TABLE projects (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'project-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  status      TEXT NOT NULL
    CHECK (status IN ('active', 'planning', 'on_hold', 'completed')),
  progress    INTEGER NOT NULL CHECK (progress BETWEEN 0 AND 100),
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE stories (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'story-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  progress    INTEGER NOT NULL CHECK (progress BETWEEN 0 AND 100),
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE tasks (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'task-*'),
  title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  -- Assignee (wire v1.4, D5): OPTIONAL - NULL means Unassigned (the one
  -- nullable reference). Deleting a member unassigns their tasks (SET NULL;
  -- the rows survive). Unassigned tasks are Manager-editable only
  -- (docs/auth/DESIGN.md §6).
  assignee_id TEXT REFERENCES members (id) ON DELETE SET NULL,
  -- Workspace scope (wire v1.4, tenancy).
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  -- Required links (wire v1.2): every task belongs to exactly one project
  -- and one story; the default "Backlog" project/story are the fallback
  -- (migration 0009 backfilled the legacy nulls). A project/story with
  -- linked tasks cannot be deleted (RESTRICT - the required-ownership rule).
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  story_id    TEXT NOT NULL REFERENCES stories (id) ON DELETE RESTRICT,
  -- Nullable self-FK (wire v1.1): this task's parent. The tree is
  -- self-parent-free and acyclic (trigger below); ON DELETE SET NULL is
  -- enforced in the repository layer (deleting a parent orphans its children
  -- to the top level), so the column carries no DB-level FK. The fresh schema
  -- and the migration-0005 (ALTER TABLE) schema end up identical.
  parent_id   TEXT,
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
  updated_at  TEXT NOT NULL,
  -- When the task last entered its current status (wire v1.1, migration
  -- 0006). Server-owned: insert_task sets it to created_at and update_task
  -- rewrites it on status change - the repository layer always writes it
  -- explicitly, so no read path can ever see the migrated DB's one-time
  -- backfill default ('').
  status_changed_at TEXT NOT NULL,
  -- Estimated effort in hours (wire v1.3, migration 0011): the planning
  -- estimate the timeline's hollow duration bar scales from (workdays =
  -- hours / the owner's capacity_hours_per_day). The default (8 = one
  -- workday) backfills pre-v1.3 rows; insert_task initializes it at
  -- creation and the task forms edit it.
  estimated_effort_hours REAL NOT NULL DEFAULT 8
    CHECK (estimated_effort_hours > 0)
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
-- (wire contract §3.2). The workspace scoping column is likewise a plain
-- column (wire v1.4, tenancy - migration 0013). The type/entity vocabulary
-- is the member_* one (the owner_* values were rewritten by 0013; prose
-- messages are history and were preserved as recorded).
CREATE TABLE activities (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL
    CHECK (type IN (
      'task_created', 'task_updated', 'task_status_changed', 'task_deleted',
      'task_commented',
      'project_created', 'project_updated', 'project_deleted',
      'story_created', 'story_updated', 'story_deleted',
      'team_created', 'team_updated', 'team_deleted',
      'member_created', 'member_updated', 'member_deleted',
      'system')),
  entity_type  TEXT
    CHECK (entity_type IN ('task', 'project', 'story', 'team', 'member')
      OR entity_type IS NULL),
  entity_id    TEXT,
  entity_label TEXT
    CHECK (entity_label IS NULL OR length(entity_label) <= 120),
  message      TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 300),
  timestamp    TEXT NOT NULL,
  workspace_id TEXT NOT NULL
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

-- Sub-tasks (wire v1.1): a task's optional parent (single link, a tree). A
-- self-parent is rejected on insert; any cycle at any depth is rejected on
-- update (walking up the parent links from the new parent reaches the task).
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

-- Indexes for the app's common read paths.
CREATE INDEX idx_member_teams_team   ON member_teams (team_id);
CREATE INDEX idx_tasks_project        ON tasks (project_id);
CREATE INDEX idx_tasks_assignee       ON tasks (assignee_id);
CREATE INDEX idx_tasks_story          ON tasks (story_id);
CREATE INDEX idx_tasks_status         ON tasks (status);
CREATE INDEX idx_tasks_project_status ON tasks (project_id, status);
CREATE INDEX idx_tasks_due            ON tasks (due_date);
CREATE INDEX idx_tasks_parent         ON tasks (parent_id);
CREATE INDEX idx_dependencies_from    ON task_dependencies (depends_on_id);
CREATE INDEX idx_activities_time      ON activities (timestamp);

-- Labels (wire v1.1): lightweight task tags. No timestamps - the list is
-- ordered alphabetically (the modern-app picker); a label is never
-- updated, and deleting it (or a task) cascades the join edges away.
-- name is unique case-insensitively (the workspace document enforces the
-- same rule); color is lowercase #rrggbb hex.
CREATE TABLE labels (
  id    TEXT PRIMARY KEY CHECK (id GLOB 'label-*'),
  name  TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(name) BETWEEN 1 AND 24),
  color TEXT NOT NULL
    CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE
);

-- Task<->label edges: unique (composite PRIMARY KEY); both endpoints cascade.
CREATE TABLE task_labels (
  task_id  TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES labels (id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, label_id)
);

CREATE INDEX idx_task_labels_label ON task_labels (label_id);

-- Comments + reactions (wire v1.1): task discussions and per-member
-- reactions. The task endpoint cascades; the author SET NULLs (the comment
-- survives member deletion, rendered as "Former member"). One reaction per
-- (comment, author, emoji) - the UI toggles instead of stacking. (The
-- reaction's person column was owner_id until wire v1.4 / migration 0013
-- renamed it author_id - the "owner" concept is fully deprecated.)
CREATE TABLE task_comments (
  id         TEXT PRIMARY KEY CHECK (id GLOB 'comment-*'),
  task_id    TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  author_id  TEXT REFERENCES members (id) ON DELETE SET NULL,
  body       TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_task_comments_task ON task_comments (task_id, created_at);

CREATE TABLE comment_reactions (
  id         TEXT PRIMARY KEY CHECK (id GLOB 'reaction-*'),
  comment_id TEXT NOT NULL REFERENCES task_comments (id) ON DELETE CASCADE,
  author_id  TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (comment_id, author_id, emoji)
);

CREATE INDEX idx_comment_reactions_comment ON comment_reactions (comment_id);

-- Auth + tenancy (User Login epic, migrations 0012 + 0013): the workspace
-- root, the global login accounts, their sessions, the password-reset OTPs,
-- and the append-only audit trail. The E-R refinement (owners->members,
-- tasks.assignee_id, workspace scoping of the tenant tables, and
-- workspaces.assignee_member_id) landed with migration 0013 - this mirror
-- stays DDL-only (the seed rows live in the migrations).
CREATE TABLE workspaces (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'workspace-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  -- The workspace-level responsibility (wire v1.4): a manager-role Member of
  -- this workspace, or NULL. The manager-role invariant is app-enforced
  -- (SQLite cannot express cross-table CHECKs); ON DELETE SET NULL - deleting
  -- the member clears the responsibility rather than the workspace.
  assignee_member_id TEXT REFERENCES members (id) ON DELETE SET NULL
);

CREATE TABLE accounts (
  id            TEXT PRIMARY KEY CHECK (id GLOB 'account-*'),
  login         TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  password_hash TEXT NOT NULL,
  email         TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE sessions (
  id                  TEXT PRIMARY KEY,
  account_id          TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  active_workspace_id TEXT REFERENCES workspaces (id) ON DELETE CASCADE,
  created_at          TEXT NOT NULL,
  expires_at          TEXT NOT NULL
);

CREATE TABLE password_reset_otps (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'otp-*'),
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  consumed    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE TABLE audit_events (
  id           TEXT PRIMARY KEY CHECK (id GLOB 'audit-*'),
  actor_id     TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  workspace_id TEXT REFERENCES workspaces (id) ON DELETE SET NULL,
  action       TEXT NOT NULL,
  entity_type  TEXT,
  entity_id    TEXT,
  changes      TEXT,
  timestamp    TEXT NOT NULL
);

CREATE INDEX idx_audit_timestamp ON audit_events (timestamp);
CREATE INDEX idx_audit_entity ON audit_events (entity_type, entity_id);
CREATE INDEX idx_audit_actor ON audit_events (actor_id, timestamp);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);
CREATE INDEX idx_otps_account ON password_reset_otps (account_id);

-- Login throttling counters (migration 0015). Operational state, not
-- workspace data: no workspace_id, no foreign keys, nothing user-visible.
-- Persisted rather than held in process memory so a service restart cannot
-- clear a lockout (security review P1).
CREATE TABLE login_failures (
  login    TEXT NOT NULL,
  ip       TEXT NOT NULL,
  at_epoch REAL NOT NULL CHECK (at_epoch > 0)
);

CREATE INDEX idx_login_failures_lookup ON login_failures (login, ip, at_epoch);

