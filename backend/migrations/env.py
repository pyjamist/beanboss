"""Alembic environment for the BeanBoss SQLite database.

Migrations are hand-written (DDL + data) — the service has no SQLAlchemy
models, and the wire contract in schema/models.py (not the DDL) is the API
boundary. The database location mirrors backend/database.py: BEANBOSS_DB
env var, default data/beanboss.db.
"""
from __future__ import annotations

import os
import sys
from logging.config import fileConfig

from alembic import context
from sqlalchemy import create_engine
from sqlalchemy.pool import NullPool

config = context.config

if config.config_file_name is not None:
    # disable_existing_loggers=False — the default would silently disable
    # every logger that already exists (e.g. the service's "beanboss" JSON
    # logger configured at startup) while alembic applies migrations.
    fileConfig(config.config_file_name, disable_existing_loggers=False)

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from backend import database  # noqa: E402  (single source of truth for the path)

# Manual migrations: no autogenerate metadata.
target_metadata = None


def run_migrations_offline() -> None:
    context.configure(
        url=f"sqlite:///{database.db_path()}",
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_as_batch=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    # NullPool: migrations must not leave pooled connections open on the
    # database file. A lingering connection blocks the exclusive
    # journal-mode switch (delete -> WAL) that the next connection performs
    # after a restore replaces the database file ("database is locked").
    engine = create_engine(f"sqlite:///{database.db_path()}", poolclass=NullPool)
    # SQLite enforces FKs (incl. ON DELETE CASCADE/RESTRICT/SET NULL used by
    # the DDL) only when the pragma is set per connection; mirror
    # backend/database.py:connect() so migrations see the same rules.
    from sqlalchemy import event

    @event.listens_for(engine, "connect")
    def _fk_pragma_on_connect(dbapi_connection, _record):
        dbapi_connection.execute("PRAGMA foreign_keys = ON")

    try:
        with engine.connect() as connection:
            context.configure(
                connection=connection,
                target_metadata=target_metadata,
                render_as_batch=True,
            )
            with context.begin_transaction():
                context.run_migrations()
    finally:
        engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
