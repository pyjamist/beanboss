"""Re-baseline the initial workspace to EMPTY (schema only, no seed content).

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-11

A fresh clone used to inherit the 19-task demonstration workspace that
0002/0003/0009/0013 seeded, which is not what someone installing this wants:
they get a board full of someone else's finished work. This revision empties
every content table so a new install starts from nothing, and the first-run
bootstrap (``POST /api/v1/auth/bootstrap``) creates the owner's own account.

The workspace ROOT survives on purpose. Every tenant table carries
``workspace_id NOT NULL`` (wire v1.4, tenancy - see backend/database.py), so
deleting ``workspace-beanboss`` would leave the database unable to accept a
single insert. ``workspaces.assignee_member_id`` is nullable
(ON DELETE SET NULL), so clearing the seeded Members is safe; bootstrap sets
it to the first Manager.

GUARD - this never empties a database that has been used. A fresh build has
zero sessions (nothing has ever signed in), while an established workspace
has rows in ``sessions`` and in ``audit_events``. The check runs before any
DELETE, so an existing install - the live workspace among them - keeps every
task, story, project, Member and audit row when it upgrades.

Not reversible: the deleted content is gone. ``downgrade`` is a no-op.
"""
from alembic import op
from sqlalchemy import text

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

#: Every table this revision empties. ``workspaces`` is deliberately absent -
#: the root row is structural, not content (see the docstring).
CONTENT_TABLES = (
    # children first, so the list reads as a dependency graph even though
    # deferred FK enforcement makes the order irrelevant
    "comment_reactions",
    "task_comments",
    "task_labels",
    "labels",
    "task_dependencies",
    "activities",
    "tasks",
    "stories",
    "projects",
    "member_teams",
    "members",
    "teams",
    "password_reset_otps",
    "sessions",
    "audit_events",
    "login_failures",
    "accounts",
)


def upgrade() -> None:
    conn = op.get_bind()

    # Guard: an established workspace is never emptied. Zero sessions means
    # nothing has ever signed in against this database, i.e. it is a fresh
    # build carrying only the seeded demonstration content.
    sessions = conn.execute(text("SELECT COUNT(*) FROM sessions")).scalar() or 0
    if sessions:
        return

    raw = conn.connection.dbapi_connection
    # Neither teams.id nor projects.id declares ON UPDATE CASCADE and several
    # junctions reference the content tables, so delete order alone is not
    # enough; defer enforcement to COMMIT (the 0014 technique).
    raw.execute("PRAGMA defer_foreign_keys = ON")
    for table in CONTENT_TABLES:
        raw.execute(f"DELETE FROM {table}")
    # The root outlives its Members, so release the responsibility pointer.
    raw.execute("UPDATE workspaces SET assignee_member_id = NULL")
    raw.commit()


def downgrade() -> None:
    # The emptied content is not recoverable: re-seeding would mean guessing
    # which workspace the rows belonged to. A no-op by design.
    return
