"""Allow the ``task_commented`` activity type (wire v1.1).

Revision ID: 0008
Revises: 0007
Create Date: 2026-11-28

Migration 0007 added the ``task_comments`` / ``comment_reactions`` tables,
but comment creation also appends a ``task_commented`` activity event — and
the existing ``activities.type`` CHECK constraint (SQLite cannot extend a
CHECK in place) rejects that value. This migration rebuilds ``activities``
with the expanded enum using the standard SQLite table-rebuild procedure:
create the new table, copy the rows, drop the old one, rename, recreate
the index. No rows change; ``activities`` carries no foreign keys, so no
FK remapping is needed. The fresh schema
(``src/lib/persistence/schema.sql``) already declares the expanded CHECK,
so fresh and migrated databases stay behaviorally identical.
"""
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None

REBUILD = """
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
  SELECT id, type, entity_type, entity_id, entity_label, message, timestamp
  FROM activities;

DROP TABLE activities;
ALTER TABLE activities_new RENAME TO activities;
CREATE INDEX idx_activities_time ON activities (timestamp);
"""


def _script(sql: str) -> None:
    """Run a multi-statement SQL script via the raw sqlite3 connection."""
    raw = op.get_bind().connection.dbapi_connection
    raw.executescript(sql)
    raw.commit()


def upgrade() -> None:
    _script(REBUILD)


def downgrade() -> None:
    # Rebuild the table with the pre-0008 enum. Rows of type
    # ``task_commented`` would violate the old CHECK; none can exist in a
    # database that is rolled back across 0008 only when 0007's tables are
    # also removed (downgrade them together in that case).
    _script(
        """
CREATE TABLE activities_new (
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
INSERT INTO activities_new (id, type, entity_type, entity_id, entity_label,
                            message, timestamp)
  SELECT id, type, entity_type, entity_id, entity_label, message, timestamp
  FROM activities WHERE type <> 'task_commented';
DROP TABLE activities;
ALTER TABLE activities_new RENAME TO activities;
CREATE INDEX idx_activities_time ON activities (timestamp);
"""
    )
