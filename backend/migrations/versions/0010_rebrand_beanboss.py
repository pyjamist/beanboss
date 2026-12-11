"""Retired: the rebrand now lives in the initial seed (data only).

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-03

History. This revision originally re-branded the seeded workspace in place
(team, project, one story, two task descriptions and two activity rows),
because the standing rule was that applied migrations are never edited - so
0002 kept its original values and the rename happened here instead.

Under an explicit operator waiver (2026-12-11) that rule was reversed for this
repository: 0002 now seeds the final brand names and the beanboss-prefixed
identifiers directly, so there is nothing left for this revision to rename.

The revision id and down_revision are retained unchanged purely so that
databases already at or beyond 0010 keep a valid alembic history; upgrade()
is a no-op. Companion revision 0014 performs the identifier rename for
databases seeded before the waiver, so no data is lost either way.
"""

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # No-op: the rebrand is folded into the 0002 seed (see the module docstring).
    return


def downgrade() -> None:
    # Brand re-baselines are not undone.
    return