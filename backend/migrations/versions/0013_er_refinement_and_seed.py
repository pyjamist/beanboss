"""E-R refinement: owners -> members + tenancy scoping + seed (User Login epic, task E39.3).

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-09

The atomic backend cutover (docs/auth/DESIGN.md sections 1-3, 10;
TERMINOLOGY.md sections 2, 4). Steps, following the 0008/0009 table-rebuild
pattern for dependent FKs (with foreign_keys=OFF around the rebuilds so the
DROPs are pure DDL — the dependent tables keep their FK clauses, which
re-target the rebuilt tables BY NAME):

1.  ``ALTER TABLE owners RENAME TO members`` — SQLite rewrites the FK clauses
    of the dependent tables (tasks.owner_id, task_comments.author_id,
    comment_reactions.owner_id) to ``members`` by name.
2.  Create the ``member_teams`` junction (D6 many-to-many) and backfill it
    from the old single ``team_id`` (old owner-* ids; rewritten in step 4 —
    team_id was NOT NULL, so every legacy member has exactly one link).
3.  Rebuild ``members``: ``workspace_id`` (the seeded workspace), ``role``
    (legacy rows migrate as ``developer`` — the safe default: a migration
    grants no privileges), nullable UNIQUE ``account_id``, ``member-*`` id
    CHECK; ``team_id`` is DROPPED (membership lives in the junction).
4.  Rewrite ``member_teams.member_id`` owner-* -> member-*; replace the
    dropped ``idx_owners_team`` with ``idx_member_teams_team`` (the
    team -> members read path; the PK covers member -> teams).
5.  Rebuild ``tasks``: ``owner_id NOT NULL`` -> ``assignee_id`` nullable
    (D5; ON DELETE SET NULL — deleting a member unassigns their tasks and
    the rows survive; the members router keeps the reassign-first guard as
    the app-level rule, so the SET NULL is the safety net for non-API
    paths), plus ``workspace_id NOT NULL`` (ON DELETE CASCADE — tenancy).
    Triggers are recreated verbatim; idx_tasks_owner -> idx_tasks_assignee.
6.  Rebuild ``teams``/``projects``/``stories``/``labels`` with
    ``workspace_id NOT NULL`` (ON DELETE CASCADE — tenancy).
7.  Rebuild ``activities`` with ``workspace_id`` (a PLAIN column — the feed
    is denormalized by design, no FKs) and the ``member_*`` type/entity
    CHECK vocabulary; rewrite ``type``/``entity_type``/``entity_id`` values.
    Prose ``message``s are history and stay untouched (flagged
    interpretation #7).
8.  Rewrite ``task_comments.author_id`` values (plain UPDATE — the FK was
    re-pointed in step 1; the SET NULL semantics are unchanged).
9.  ``comment_reactions``: RENAME COLUMN owner_id -> author_id (the UNIQUE
    (comment_id, author_id, emoji) constraint follows the column) + value
    rewrite — the reaction's author; "owner" is fully deprecated.
10. ``workspaces.assignee_member_id`` (FK members, ON DELETE SET NULL; the
    manager-role invariant is app-enforced — SQLite cannot express
    cross-table CHECKs).
11. Seed (DESIGN section 10; AUDIT.md section 7): Accounts for the three
    existing people (``maya.chen``/``robin.alvarez``/``sam.okafor``,
    developer) + Bean Boss (``bean.boss``, manager); link the accounts;
    Bean Boss joins the core team; the workspace assignee = Bean Boss's
    Member; the ``member_created`` feed event; audit seed rows
    (``account_provisioned`` x4, ``member_role_changed`` x4,
    ``workspace_assignee_changed`` x1 — actor NULL = system). The password
    hash is argon2id of one shared default password whose VALUE is recorded
    nowhere in the repo (product-owner instruction; the hash was generated
    once in an ephemeral script and is safe to embed).

All seeded timestamps are pinned for determinism (the 0002/0012 convention):
re-running the migration set from scratch reproduces the same rows.

Row preservation: counts, names, capacities, timestamps, team links (via the
junction), task assignments (owner-* -> member-*), and activity prose are
preserved — backend/tests/test_migrations.py proves it before/after.

Restore-compat: a backup taken before 0012 restores an old-schema file; the
startup ``run_migrations()`` re-applies the chain (self-healing, as 0012).

Downgrade: a dev-only escape hatch (the 0009 convention), NOT a data
migration. It reverses the DDL and rewrites as losslessly as possible
immediately after the upgrade (right after the upgrade no assignee_id is
NULL — every old owner_id was NOT NULL). On a database that drifted since
(runtime-unassigned tasks, multi-team members) it fails loudly (NOT NULL) or
collapses team_ids to the first team; restore a backup instead.
"""
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

TS = "2026-12-09T00:00:00Z"
WS = "workspace-beanboss"
CORE_TEAM = "team-beanboss-core"  # seeded by 0002 (the 0009 'project-backlog' precedent)
# argon2id of the shared default password — value recorded nowhere (DESIGN
# section 10); generated once in an ephemeral script, safe to embed.
PASSWORD_HASH = (
    "$argon2id$v=19$m=65536,t=3,p=4"
    "$M5B8JL5eMMbPrQ9/VbVkZA$UoFNPTdHZoVv9+/Yj+fDIjah4kqF2h2VUK+AIhNDTEg"
)

# ---------------------------------------------------------------------------
# Phase 1 — the rename + the junction capture (consistent under FK ON: the
# junction rows carry the OLD ids while the members table still does).
# ---------------------------------------------------------------------------

RENAME_AND_JUNCTION = """
ALTER TABLE owners RENAME TO members;

CREATE TABLE member_teams (
  member_id TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
  team_id   TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  PRIMARY KEY (member_id, team_id)
);

-- Backfill from the old single team_id (D6: many-to-many starts from
-- single membership). The ids are owner-* here; step 4 rewrites them.
INSERT INTO member_teams (member_id, team_id)
SELECT id, team_id FROM members;
"""

# ---------------------------------------------------------------------------
# Phase 2 — the rebuilds (foreign_keys=OFF; see the module docstring).
# ---------------------------------------------------------------------------

MEMBERS_REBUILD = f"""
CREATE TABLE members_new (
  id         TEXT PRIMARY KEY CHECK (id GLOB 'member-*'),
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  -- Workspace scope (wire v1.4, tenancy): every member belongs to exactly
  -- one workspace; deleting a workspace cascades its members.
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  -- Per-workspace role (wire v1.4): 'manager' or 'developer'. Legacy rows
  -- migrate as 'developer' — the safe default (a migration grants no
  -- privileges; only an explicit Manager action raises a role).
  role       TEXT NOT NULL CHECK (role IN ('manager', 'developer')),
  -- The linked login account (auth domain — accounts live outside the
  -- workspace document). Nullable: a member without an account cannot log
  -- in. UNIQUE: at most one member per account. Deleting an account
  -- unlinks it (SET NULL); it never deletes the member.
  account_id TEXT UNIQUE REFERENCES accounts (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Effective working hours per day (wire v1.3, migration 0011) — preserved.
  capacity_hours_per_day REAL NOT NULL DEFAULT 8
    CHECK (capacity_hours_per_day > 0 AND capacity_hours_per_day <= 24)
);

INSERT INTO members_new (id, name, workspace_id, role, account_id,
                         created_at, updated_at, capacity_hours_per_day)
SELECT 'member-' || substr(id, 7), name, '{WS}', 'developer', NULL,
       created_at, updated_at, capacity_hours_per_day
FROM members;

DROP TABLE members;
ALTER TABLE members_new RENAME TO members;
"""

MEMBERS_JUNCTION_REWRITE = """
UPDATE member_teams
SET member_id = 'member-' || substr(member_id, 7)
WHERE member_id LIKE 'owner-%';

-- Replaces idx_owners_team (dropped with the rebuild) for the team -> members
-- read path; the PK (member_id, team_id) covers member -> teams.
CREATE INDEX idx_member_teams_team ON member_teams (team_id);
"""

TASK_TRIGGERS = """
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

TASKS_REBUILD = f"""
CREATE TABLE tasks_new (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'task-*'),
  title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  -- Assignee (wire v1.4, D5): OPTIONAL — NULL means Unassigned. Deleting a
  -- member unassigns their tasks (SET NULL; the rows survive — Unassigned is
  -- a first-class state). The members router keeps the reassign-first guard
  -- (409) as the app-level rule; the SET NULL is the safety net.
  assignee_id TEXT REFERENCES members (id) ON DELETE SET NULL,
  -- Workspace scope (wire v1.4, tenancy): deleting a workspace cascades its
  -- tasks.
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  -- Required links (wire v1.2): preserved verbatim from 0009.
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  story_id    TEXT NOT NULL REFERENCES stories (id) ON DELETE RESTRICT,
  -- Nullable self-FK (wire v1.1): preserved (triggers below).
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
  status_changed_at TEXT NOT NULL,
  estimated_effort_hours REAL NOT NULL DEFAULT 8
    CHECK (estimated_effort_hours > 0)
);

INSERT INTO tasks_new (id, title, description, assignee_id, workspace_id,
                       project_id, story_id, parent_id, status, priority,
                       due_date, created_at, updated_at, status_changed_at,
                       estimated_effort_hours)
SELECT id, title, description, 'member-' || substr(owner_id, 7), '{WS}',
       project_id, story_id, parent_id, status, priority, due_date,
       created_at, updated_at, status_changed_at, estimated_effort_hours
FROM tasks;

DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;

{TASK_TRIGGERS}

CREATE INDEX idx_tasks_project        ON tasks (project_id);
CREATE INDEX idx_tasks_assignee       ON tasks (assignee_id);
CREATE INDEX idx_tasks_story          ON tasks (story_id);
CREATE INDEX idx_tasks_status         ON tasks (status);
CREATE INDEX idx_tasks_project_status ON tasks (project_id, status);
CREATE INDEX idx_tasks_due            ON tasks (due_date);
CREATE INDEX idx_tasks_parent         ON tasks (parent_id);
"""

TENANT_REBUILDS = f"""
CREATE TABLE teams_new (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'team-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO teams_new (id, name, description, workspace_id, created_at, updated_at)
SELECT id, name, description, '{WS}', created_at, updated_at FROM teams;
DROP TABLE teams;
ALTER TABLE teams_new RENAME TO teams;

CREATE TABLE projects_new (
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
INSERT INTO projects_new (id, name, description, status, progress,
                          workspace_id, created_at, updated_at)
SELECT id, name, description, status, progress, '{WS}', created_at, updated_at
FROM projects;
DROP TABLE projects;
ALTER TABLE projects_new RENAME TO projects;

CREATE TABLE stories_new (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'story-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  progress    INTEGER NOT NULL CHECK (progress BETWEEN 0 AND 100),
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO stories_new (id, name, description, progress, workspace_id,
                         created_at, updated_at)
SELECT id, name, description, progress, '{WS}', created_at, updated_at
FROM stories;
DROP TABLE stories;
ALTER TABLE stories_new RENAME TO stories;

CREATE TABLE labels_new (
  id    TEXT PRIMARY KEY CHECK (id GLOB 'label-*'),
  name  TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(name) BETWEEN 1 AND 24),
  color TEXT NOT NULL
    CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE
);
INSERT INTO labels_new (id, name, color, workspace_id)
SELECT id, name, color, '{WS}' FROM labels;
DROP TABLE labels;
ALTER TABLE labels_new RENAME TO labels;
"""

ACTIVITIES_REBUILD = f"""
CREATE TABLE activities_new (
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
  -- Workspace scope (wire v1.4, tenancy). A PLAIN column: the feed is
  -- denormalized by design (no FKs — the timeline stays meaningful after the
  -- referenced entity is deleted), so the scoping column carries no FK either.
  workspace_id TEXT NOT NULL
);

-- The vocabulary rewrite: type/entity_type/entity_id values move to the
-- member_* vocabulary; the prose messages are history and stay untouched.
INSERT INTO activities_new (id, type, entity_type, entity_id, entity_label,
                            message, timestamp, workspace_id)
SELECT
  id,
  CASE WHEN type IN ('owner_created', 'owner_updated', 'owner_deleted')
       THEN 'member_' || substr(type, 7) ELSE type END,
  CASE WHEN entity_type = 'owner' THEN 'member' ELSE entity_type END,
  CASE WHEN entity_id LIKE 'owner-%' THEN 'member-' || substr(entity_id, 7)
       ELSE entity_id END,
  entity_label,
  message,
  timestamp,
  '{WS}'
FROM activities;

DROP TABLE activities;
ALTER TABLE activities_new RENAME TO activities;

CREATE INDEX idx_activities_time ON activities (timestamp);
"""

COMMENT_REWRITES = """
-- task_comments.author_id: plain value rewrite (the FK clause was re-pointed
-- to members by the RENAME; the SET NULL semantics are unchanged — deleting
-- a member keeps the comment, rendered as "Former member").
UPDATE task_comments
SET author_id = 'member-' || substr(author_id, 7)
WHERE author_id LIKE 'owner-%';

-- comment_reactions: owner_id -> author_id (the person the reaction is BY —
-- the "owner" concept is fully deprecated, TERMINOLOGY.md section 2).
-- RENAME COLUMN carries the UNIQUE (comment_id, author_id, emoji) constraint
-- and the FK clause with it (SQLite >= 3.25).
ALTER TABLE comment_reactions RENAME COLUMN owner_id TO author_id;

UPDATE comment_reactions
SET author_id = 'member-' || substr(author_id, 7)
WHERE author_id LIKE 'owner-%';
"""

WORKSPACE_ASSIGNEE = """
-- The workspace-level responsibility (wire v1.4): a manager-role Member of
-- this workspace, or NULL. The manager-role invariant is app-enforced
-- (SQLite cannot express cross-table CHECKs); ON DELETE SET NULL — deleting
-- the member clears the responsibility rather than the workspace.
ALTER TABLE workspaces
  ADD COLUMN assignee_member_id TEXT REFERENCES members (id) ON DELETE SET NULL;
"""

# ---------------------------------------------------------------------------
# Phase 3 — the seed (DESIGN section 10; AUDIT.md section 7).
# ---------------------------------------------------------------------------

SEED = f"""
-- Accounts: the three existing people (developer) + Bean Boss (manager).
-- One shared default password (argon2id hash; the value is recorded nowhere).
INSERT INTO accounts (id, login, display_name, password_hash, email,
                      created_at, updated_at) VALUES
  ('account-maya-chen', 'maya.chen', 'Maya Chen', '{PASSWORD_HASH}', NULL, '{TS}', '{TS}'),
  ('account-robin-alvarez', 'robin.alvarez', 'Robin Alvarez', '{PASSWORD_HASH}', NULL, '{TS}', '{TS}'),
  ('account-sam-okafor', 'sam.okafor', 'Sam Okafor', '{PASSWORD_HASH}', NULL, '{TS}', '{TS}'),
  ('account-bean-boss', 'bean.boss', 'Bean Boss', '{PASSWORD_HASH}', NULL, '{TS}', '{TS}');

-- Link the existing people to their accounts (the members rebuild linked
-- nobody — the seed runs after it, so the links are explicit here).
UPDATE members SET account_id = 'account-maya-chen' WHERE id = 'member-maya-chen';
UPDATE members SET account_id = 'account-robin-alvarez' WHERE id = 'member-robin-alvarez';
UPDATE members SET account_id = 'account-sam-okafor' WHERE id = 'member-sam-okafor';

-- Bean Boss: the manager member (core team) + the workspace assignee.
INSERT INTO members (id, name, workspace_id, role, account_id,
                     created_at, updated_at, capacity_hours_per_day)
VALUES ('member-bean-boss', 'Bean Boss', '{WS}', 'manager', 'account-bean-boss',
        '{TS}', '{TS}', 8);
INSERT INTO member_teams (member_id, team_id)
VALUES ('member-bean-boss', '{CORE_TEAM}');

UPDATE workspaces
SET assignee_member_id = 'member-bean-boss', updated_at = '{TS}'
WHERE id = '{WS}';

-- The feed event (DESIGN section 10): actor NULL = system.
INSERT INTO activities (id, type, entity_type, entity_id, entity_label,
                        message, timestamp, workspace_id)
VALUES ('activity-e39-seed', 'member_created', 'member', 'member-bean-boss',
        'Bean Boss', 'Member “Bean Boss” added', '{TS}', '{WS}');

-- Audit seed rows (AUDIT.md sections 4, 7; actor NULL = system).
INSERT INTO audit_events (id, actor_id, workspace_id, action, entity_type,
                          entity_id, changes, timestamp) VALUES
  ('audit-e39-seed-01', NULL, NULL, 'account_provisioned', 'account',
   'account-maya-chen', '{{"login": "maya.chen", "role": "developer"}}', '{TS}'),
  ('audit-e39-seed-02', NULL, NULL, 'account_provisioned', 'account',
   'account-robin-alvarez', '{{"login": "robin.alvarez", "role": "developer"}}', '{TS}'),
  ('audit-e39-seed-03', NULL, NULL, 'account_provisioned', 'account',
   'account-sam-okafor', '{{"login": "sam.okafor", "role": "developer"}}', '{TS}'),
  ('audit-e39-seed-04', NULL, NULL, 'account_provisioned', 'account',
   'account-bean-boss', '{{"login": "bean.boss", "role": "manager"}}', '{TS}'),
  ('audit-e39-seed-05', NULL, '{WS}', 'member_role_changed', 'member',
   'member-maya-chen', '{{"from": null, "to": "developer"}}', '{TS}'),
  ('audit-e39-seed-06', NULL, '{WS}', 'member_role_changed', 'member',
   'member-robin-alvarez', '{{"from": null, "to": "developer"}}', '{TS}'),
  ('audit-e39-seed-07', NULL, '{WS}', 'member_role_changed', 'member',
   'member-sam-okafor', '{{"from": null, "to": "developer"}}', '{TS}'),
  ('audit-e39-seed-08', NULL, '{WS}', 'member_role_changed', 'member',
   'member-bean-boss', '{{"from": null, "to": "manager"}}', '{TS}'),
  ('audit-e39-seed-09', NULL, '{WS}', 'workspace_assignee_changed', 'workspace',
   '{WS}', '{{"from": null, "to": "member-bean-boss"}}', '{TS}');
"""

UPGRADE_PHASE2 = (
    MEMBERS_REBUILD
    + MEMBERS_JUNCTION_REWRITE
    + TASKS_REBUILD
    + TENANT_REBUILDS
    + ACTIVITIES_REBUILD
    + COMMENT_REWRITES
    + WORKSPACE_ASSIGNEE
)


def _script(sql: str) -> None:
    """Run a multi-statement SQL script via the raw sqlite3 connection."""
    raw = op.get_bind().connection.dbapi_connection
    raw.executescript(sql)
    raw.commit()


def _raw() -> "sqlite3.Connection":
    """The bare sqlite3 connection behind the alembic bind."""
    return op.get_bind().connection.dbapi_connection


def upgrade() -> None:
    # 1. Rename + junction capture: consistent under FK ON (the junction rows
    #    carry the old ids while the members table still does).
    _script(RENAME_AND_JUNCTION)

    # 2. The rebuilds must not fire FK actions: with foreign_keys=ON, DROP
    #    TABLE performs an implicit DELETE and the dependent tables' cascade
    #    actions would wipe their rows. Disabling enforcement for the rebuilds
    #    makes the DROPs pure DDL (the 0009 pattern); the dependent tables
    #    keep their FK clauses, which re-target the rebuilt tables by name.
    raw = _raw()
    raw.commit()  # PRAGMA foreign_keys needs no active transaction
    fk_before = raw.execute("PRAGMA foreign_keys").fetchone()[0]
    if fk_before:
        raw.execute("PRAGMA foreign_keys=OFF")
    try:
        _script(UPGRADE_PHASE2)
    finally:
        if fk_before:
            raw.execute("PRAGMA foreign_keys=ON")

    # 3. The seed (FK back ON: every seeded reference resolves).
    _script(SEED)

# ---------------------------------------------------------------------------
# Downgrade — dev-only escape hatch (NOT a data migration; see the module
# docstring). Reverses the DDL and rewrites as losslessly as possible
# immediately after the upgrade. Caveats: runtime-unassigned tasks fail the
# owner_id NOT NULL (loudly); multi-team members collapse to their first
# junction team; runtime sessions/OTPs of the seeded accounts are deleted
# (FK OFF skips the cascade).
# ---------------------------------------------------------------------------

DOWNGRADE = f"""
-- 1. Remove the seed rows.
DELETE FROM audit_events WHERE id LIKE 'audit-e39-seed-%';
DELETE FROM activities WHERE id = 'activity-e39-seed';
DELETE FROM sessions WHERE account_id IN
  ('account-maya-chen', 'account-robin-alvarez', 'account-sam-okafor', 'account-bean-boss');
DELETE FROM password_reset_otps WHERE account_id IN
  ('account-maya-chen', 'account-robin-alvarez', 'account-sam-okafor', 'account-bean-boss');
DELETE FROM accounts WHERE id IN
  ('account-maya-chen', 'account-robin-alvarez', 'account-sam-okafor', 'account-bean-boss');
DELETE FROM member_teams WHERE member_id = 'member-bean-boss';
DELETE FROM members WHERE id = 'member-bean-boss';

-- 2. The rename back (SQLite rewrites the dependent FK clauses to `owners`).
ALTER TABLE members RENAME TO owners;

-- 3. comment_reactions: author_id -> owner_id + value rewrite.
ALTER TABLE comment_reactions RENAME COLUMN author_id TO owner_id;
UPDATE comment_reactions
SET owner_id = 'owner-' || substr(owner_id, 7)
WHERE owner_id LIKE 'member-%';

-- 4. task_comments: value rewrite.
UPDATE task_comments
SET author_id = 'owner-' || substr(author_id, 7)
WHERE author_id LIKE 'member-%';

-- 5. activities: the old vocabulary, no workspace_id, reverse rewrites.
CREATE TABLE activities_new (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL
    CHECK (type IN (
      'task_created', 'task_updated', 'task_status_changed', 'task_deleted',
      'task_commented',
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
INSERT INTO activities_new (id, type, entity_type, entity_id, entity_label,
                            message, timestamp)
SELECT
  id,
  CASE WHEN type IN ('member_created', 'member_updated', 'member_deleted')
       THEN 'owner_' || substr(type, 8) ELSE type END,
  CASE WHEN entity_type = 'member' THEN 'owner' ELSE entity_type END,
  CASE WHEN entity_id LIKE 'member-%' THEN 'owner-' || substr(entity_id, 8)
       ELSE entity_id END,
  entity_label,
  message,
  timestamp
FROM activities;
DROP TABLE activities;
ALTER TABLE activities_new RENAME TO activities;
CREATE INDEX idx_activities_time ON activities (timestamp);

-- 6. tasks: owner_id NOT NULL (RESTRICT), no workspace_id. Runtime-unassigned
--    tasks (assignee_id NULL) fail the NOT NULL — loudly, by design.
CREATE TABLE tasks_new (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'task-*'),
  title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  owner_id    TEXT NOT NULL REFERENCES owners (id) ON DELETE RESTRICT,
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  story_id    TEXT NOT NULL REFERENCES stories (id) ON DELETE RESTRICT,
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
  status_changed_at TEXT NOT NULL,
  estimated_effort_hours REAL NOT NULL DEFAULT 8
    CHECK (estimated_effort_hours > 0)
);
INSERT INTO tasks_new (id, title, description, owner_id, project_id, story_id,
                       parent_id, status, priority, due_date, created_at,
                       updated_at, status_changed_at, estimated_effort_hours)
SELECT id, title, description,
       'owner-' || substr(assignee_id, 8), project_id, story_id, parent_id,
       status, priority, due_date, created_at, updated_at, status_changed_at,
       estimated_effort_hours
FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;
{TASK_TRIGGERS}
CREATE INDEX idx_tasks_project        ON tasks (project_id);
CREATE INDEX idx_tasks_owner          ON tasks (owner_id);
CREATE INDEX idx_tasks_story          ON tasks (story_id);
CREATE INDEX idx_tasks_status         ON tasks (status);
CREATE INDEX idx_tasks_project_status ON tasks (project_id, status);
CREATE INDEX idx_tasks_due            ON tasks (due_date);
CREATE INDEX idx_tasks_parent         ON tasks (parent_id);

-- 7. The tenant tables without workspace_id.
CREATE TABLE teams_new (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'team-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO teams_new (id, name, description, created_at, updated_at)
SELECT id, name, description, created_at, updated_at FROM teams;
DROP TABLE teams;
ALTER TABLE teams_new RENAME TO teams;

CREATE TABLE projects_new (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'project-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  status      TEXT NOT NULL
    CHECK (status IN ('active', 'planning', 'on_hold', 'completed')),
  progress    INTEGER NOT NULL CHECK (progress BETWEEN 0 AND 100),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO projects_new (id, name, description, status, progress,
                          created_at, updated_at)
SELECT id, name, description, status, progress, created_at, updated_at
FROM projects;
DROP TABLE projects;
ALTER TABLE projects_new RENAME TO projects;

CREATE TABLE stories_new (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'story-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  progress    INTEGER NOT NULL CHECK (progress BETWEEN 0 AND 100),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO stories_new (id, name, description, progress, created_at, updated_at)
SELECT id, name, description, progress, created_at, updated_at FROM stories;
DROP TABLE stories;
ALTER TABLE stories_new RENAME TO stories;

CREATE TABLE labels_new (
  id    TEXT PRIMARY KEY CHECK (id GLOB 'label-*'),
  name  TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(name) BETWEEN 1 AND 24),
  color TEXT NOT NULL
    CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]')
);
INSERT INTO labels_new (id, name, color) SELECT id, name, color FROM labels;
DROP TABLE labels;
ALTER TABLE labels_new RENAME TO labels;

-- 8. owners: the old shape. team_id comes from the junction — the FIRST team
--    wins (multi-team members collapse; documented caveat). A member with no
--    team fails the NOT NULL — loudly, by design.
CREATE TABLE owners_new (
  id         TEXT PRIMARY KEY CHECK (id GLOB 'owner-*'),
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  team_id    TEXT NOT NULL REFERENCES teams (id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  capacity_hours_per_day REAL NOT NULL DEFAULT 8
    CHECK (capacity_hours_per_day > 0 AND capacity_hours_per_day <= 24)
);
INSERT INTO owners_new (id, name, team_id, created_at, updated_at,
                        capacity_hours_per_day)
SELECT 'owner-' || substr(m.id, 8), m.name,
       (SELECT mt.team_id FROM member_teams mt
         WHERE mt.member_id = m.id ORDER BY mt.team_id LIMIT 1),
       m.created_at, m.updated_at, m.capacity_hours_per_day
FROM members m;
DROP TABLE members;
ALTER TABLE owners_new RENAME TO owners;
CREATE INDEX idx_owners_team ON owners (team_id);

-- 9. The junction + the workspace column.
DROP TABLE member_teams;
ALTER TABLE workspaces DROP COLUMN assignee_member_id;
"""


def downgrade() -> None:
    raw = _raw()
    raw.commit()
    fk_before = raw.execute("PRAGMA foreign_keys").fetchone()[0]
    if fk_before:
        raw.execute("PRAGMA foreign_keys=OFF")
    try:
        _script(DOWNGRADE)
    finally:
        if fk_before:
            raw.execute("PRAGMA foreign_keys=ON")