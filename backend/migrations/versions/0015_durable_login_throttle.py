"""Persist the login-failure throttle so a restart cannot clear it.

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-11

The throttle counted failures in a module-level dict, so restarting the
service reset every (login, IP) counter and an attacker could clear a lockout
by restarting it - or simply wait for an unrelated restart. Security review
P1. The counters now live in the database, which also means they are shared
across worker processes rather than per-process.

The table is operational state, not workspace data: it has no workspace_id
(the throttle is per account login and client IP), no foreign keys, and
nothing in it is user-visible. Dropping it on downgrade loses only the
current lockout windows.
"""
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

#: Mirrors src/lib/persistence/schema.sql, kept in sync the same way every
#: other revision here is (the DDL test loads that file, not the migrations).
DDL = """
CREATE TABLE login_failures (
  login    TEXT NOT NULL,
  ip       TEXT NOT NULL,
  at_epoch REAL NOT NULL CHECK (at_epoch > 0)
);

CREATE INDEX idx_login_failures_lookup ON login_failures (login, ip, at_epoch);
"""

DROP = """
DROP INDEX IF EXISTS idx_login_failures_lookup;
DROP TABLE IF EXISTS login_failures;
"""


def _script(sql: str) -> None:
    """Run a multi-statement SQL script via the raw sqlite3 connection."""
    raw = op.get_bind().connection.dbapi_connection
    raw.executescript(sql)
    raw.commit()


def upgrade() -> None:
    _script(DDL)


def downgrade() -> None:
    # Operational state: dropping it discards any in-flight lockout windows.
    _script(DROP)

