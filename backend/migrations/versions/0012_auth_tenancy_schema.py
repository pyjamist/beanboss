"""Auth + tenancy schema (User Login epic, task E39.1).

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-09

Additive-only migration for the auth/ACL design (docs/auth/DESIGN.md
sections 1-2): creates the five new tables — ``workspaces``, ``accounts``,
``sessions``, ``password_reset_otps``, ``audit_events`` — with their indexes,
and seeds the first workspace row. Nothing existing is renamed or altered:
the E-R refinement (owners->members, tasks.assignee_id, workspace scoping,
``workspaces.assignee_member_id``) lands in 0013 (task E39.3) against these
tables, and the wire stays v1.3 until that cutover. The fresh schema in
``src/lib/persistence/schema.sql`` carries the same DDL (no seed — the
mirror is DDL-only), so both build paths end up identical.

The seeded workspace timestamp is pinned for determinism (re-running the
migration set from scratch reproduces the same rows, per the 0002
convention).

Restore-compat: a backup taken before 0012 restores an old-schema file; the
startup ``run_migrations()`` re-applies the chain, so an old backup
self-heals on the next start.
"""
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

DDL = """
CREATE TABLE workspaces (
  id          TEXT PRIMARY KEY CHECK (id GLOB 'workspace-*'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
  -- assignee_member_id is added by 0013 (its FK target `members` does not
  -- exist until the owners rename lands).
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

INSERT INTO workspaces (id, name, created_at, updated_at)
VALUES ('workspace-beanboss', 'BeanBoss', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z');
"""

DROP = """
DROP TABLE audit_events;
DROP TABLE password_reset_otps;
DROP TABLE sessions;
DROP TABLE accounts;
DROP TABLE workspaces;
"""


def _script(sql: str) -> None:
    """Run a multi-statement SQL script via the raw sqlite3 connection."""
    raw = op.get_bind().connection.dbapi_connection
    raw.executescript(sql)
    raw.commit()


def upgrade() -> None:
    _script(DDL)


def downgrade() -> None:
    _script(DROP)