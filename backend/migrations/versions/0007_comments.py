"""Comments + reactions (wire v1.1): task discussions and per-owner reactions.

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-28

Additive-only (docs/ui-redesign decision D-E12): two new tables, declared
with inline foreign keys (unlike ``ALTER TABLE ... ADD COLUMN``, a fresh
``CREATE TABLE`` can carry them — no repository-layer backstop needed):

- ``task_comments``: ``task_id`` cascades with the task; ``author_id``
  is nullable and SET NULLs when the owner is deleted (the comment
  survives, rendered as "Former member").
- ``comment_reactions``: both endpoints cascade (comment deleted -> its
  reactions vanish; owner deleted -> their reactions vanish); the
  (comment, owner, emoji) triple is UNIQUE, so one owner reacts once per
  emoji and the UI toggles instead of stacking.

Emoji values are validated at the wire boundary (``CommentReaction.emoji``
allowlist); no column changes, no row changes. The fresh schema
(``src/lib/persistence/schema.sql``) declares the identical tables, so
fresh and migrated databases stay behaviorally identical.
"""
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

DDL = """
CREATE TABLE IF NOT EXISTS task_comments (
  id         TEXT PRIMARY KEY CHECK (id GLOB 'comment-*'),
  task_id    TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  author_id  TEXT REFERENCES owners (id) ON DELETE SET NULL,
  body       TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_task_comments_task
  ON task_comments (task_id, created_at);

CREATE TABLE IF NOT EXISTS comment_reactions (
  id         TEXT PRIMARY KEY CHECK (id GLOB 'reaction-*'),
  comment_id TEXT NOT NULL REFERENCES task_comments (id) ON DELETE CASCADE,
  owner_id   TEXT NOT NULL REFERENCES owners (id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (comment_id, owner_id, emoji)
);

CREATE INDEX IF NOT EXISTS idx_comment_reactions_comment
  ON comment_reactions (comment_id);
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
DROP TABLE IF EXISTS comment_reactions;
DROP TABLE IF EXISTS task_comments;
"""
    )
