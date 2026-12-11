"""Rename the two legacy identifiers to the beanboss- prefix (data only).

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-11

0002 now seeds the beanboss-prefixed identifiers directly, so a freshly built
database never contains the legacy ones. This revision exists for databases
seeded before that change - the live workspace among them - so their existing
rows converge on the same identifiers WITHOUT a re-baseline: every task,
dependency edge, activity and junction row keeps its history.

Every statement is guarded by its pre-rename value, so a re-run and a database
built from 0002 are both no-ops.

Foreign keys. Both the service and alembic run with PRAGMA foreign_keys = ON
(backend/migrations/env.py mirrors database.py:connect()), and neither
teams.id nor projects.id declares ON UPDATE CASCADE - only ON DELETE. A
primary-key rename would therefore trip member_teams.team_id (CASCADE) and
tasks.project_id (RESTRICT). PRAGMA defer_foreign_keys moves enforcement to
COMMIT, which lets the children and the parents move together in one
transaction. The pragma is a no-op outside a transaction, so it is issued on
the migration connection before any statement runs.
"""
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

# Children first, then the parents; ordering does not matter under deferred
# enforcement, but it keeps the statement list readable as a dependency graph.
RENAME_SQL = [
    # junction rows pointing at the team
    "UPDATE member_teams SET team_id = 'team-beanboss-core' "
    "WHERE team_id = 'team-devpulse-core'",
    # every task in the project
    "UPDATE tasks SET project_id = 'project-beanboss-self' "
    "WHERE project_id = 'project-devpulse-self'",
    # denormalised activity references (no FK by design)
    "UPDATE activities SET entity_id = 'team-beanboss-core' "
    "WHERE entity_id = 'team-devpulse-core'",
    "UPDATE activities SET entity_id = 'project-beanboss-self' "
    "WHERE entity_id = 'project-devpulse-self'",
    # the parents
    "UPDATE teams SET id = 'team-beanboss-core' WHERE id = 'team-devpulse-core'",
    "UPDATE projects SET id = 'project-beanboss-self' "
    "WHERE id = 'project-devpulse-self'",
    # align display text with the 0002 seed (plain hyphen, not a dash)
    "UPDATE projects SET name = 'BeanBoss - App Development' "
    "WHERE id = 'project-beanboss-self' AND name <> 'BeanBoss - App Development'",
    "UPDATE teams SET name = 'BeanBoss Core' "
    "WHERE id = 'team-beanboss-core' AND name <> 'BeanBoss Core'",
    "UPDATE activities SET entity_label = 'BeanBoss - App Development', "
    "message = 'Project \u201cBeanBoss - App Development\u201d created' "
    "WHERE entity_id = 'project-beanboss-self' "
    "AND entity_label <> 'BeanBoss - App Development'",
]


def upgrade() -> None:
    conn = op.get_bind().connection.dbapi_connection
    conn.execute("PRAGMA defer_foreign_keys = ON")
    for stmt in RENAME_SQL:
        conn.execute(stmt)
    conn.commit()


def downgrade() -> None:
    # Identifier renames are not undone: the legacy ids are the historical
    # record of the rows this workspace was seeded with.
    return