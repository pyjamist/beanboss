"""Backup and restore for the BeanBoss database.

Backups are consistent ``VACUUM INTO`` snapshots of the SQLite file,
stored under ``config.backup_dir()`` and pruned to the most recent
``config.backup_retention()``. A restore is verified **before** the live
database is touched (integrity check, migrations, per-table row counts)
and verified **again** afterwards; if either verification fails the
previous database is put back and nothing is changed.
"""
from __future__ import annotations

import os
import re
import shutil
import sqlite3
import time

from backend import config, database, observability

#: The workspace tables (only used for the restore's row-count checks).
#: Wire v1.4: members + the member_teams junction replace owners; a backup
#: predating migration 0013 fails this verification (its schema is gone) -
#: restoring one would strand the service on the old tables, so the
#: verify-before-commit guard rejects it with backup_unreadable.
_TABLES = ("teams", "members", "member_teams", "projects", "stories", "tasks",
           "task_dependencies", "activities")

#: Backups use the beanboss- prefix. The pre-rebrand prefix was retired by
#: operator directive (no residual product-name references), so a file carrying
#: it is no longer listed, restorable, or prunable.
_NAME_RE = re.compile(r"^beanboss-[A-Za-z0-9._-]+\.db$")
_BACKUP_PREFIXES = ("beanboss-",)


class BackupError(Exception):
    """A backup/restore failure shaped as (status, code, detail)."""

    def __init__(self, status: int, code: str, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.code = code
        self.detail = detail


def backups_dir() -> str:
    """The backup directory (created on demand)."""
    path = config.backup_dir()
    os.makedirs(path, exist_ok=True)
    return path


def _backup_path(name: str) -> str:
    if not _NAME_RE.match(name):
        raise BackupError(422, "invalid_backup_name", f"Not a valid backup name: '{name}'.")
    path = os.path.join(backups_dir(), name)
    if not os.path.exists(path):
        raise BackupError(404, "not_found", f"Backup '{name}' does not exist.")
    return path


def _size(name: str) -> int:
    return os.path.getsize(os.path.join(backups_dir(), name))


def list_backups() -> list[dict]:
    """All backups, newest first (the timestamp is in the file name)."""
    names = [
        n
        for n in os.listdir(backups_dir())
        if n.startswith(_BACKUP_PREFIXES) and n.endswith(".db")
    ]
    return [
        {"name": n, "created_at": _created_at(n), "size_bytes": _size(n)}
        for n in sorted(names, reverse=True)
    ]


def _created_at(name: str) -> str:
    """The UTC timestamp embedded in the backup file name, wire format."""
    prefix = next(p for p in _BACKUP_PREFIXES if name.startswith(p))
    stem = name[len(prefix) : -len(".db")]  # e.g. 20261122T194500.123456Z
    return (
        f"{stem[0:4]}-{stem[4:6]}-{stem[6:8]}T{stem[9:11]}:{stem[11:13]}:{stem[13:15]}"
        f".{stem[16:22]}Z"
    )


def create_backup() -> dict:
    """Take a snapshot now and prune beyond the retention count."""
    directory = backups_dir()
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    name = f"beanboss-{stamp}.{int(time.time() * 1_000_000) % 1_000_000:06d}.db"
    conn = sqlite3.connect(database.db_path())
    try:
        conn.execute(f"VACUUM INTO {os.path.join(directory, name)!r}")
    finally:
        conn.close()
    _prune(config.backup_retention())
    observability.log_event(observability.logging.INFO, "backup_created", backup=name)
    return {"name": name, "created_at": _created_at(name), "size_bytes": _size(name)}


def _prune(keep: int) -> None:
    directory = backups_dir()
    names = sorted(
        (n for n in os.listdir(directory) if n.startswith(_BACKUP_PREFIXES) and n.endswith(".db")),
        reverse=True,
    )
    for name in names[max(0, keep) :]:
        os.remove(os.path.join(directory, name))


def delete_backup(name: str) -> None:
    path = _backup_path(name)
    os.remove(path)
    observability.log_event(observability.logging.INFO, "backup_deleted", backup=name)


# ---------------------------------------------------------------------------
# Restore (verify-before-commit, with rollback)
# ---------------------------------------------------------------------------


def _row_counts(conn: sqlite3.Connection) -> dict[str, int]:
    return {table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] for table in _TABLES}


def _verify_db_file(path: str) -> dict[str, int]:
    """Open a database file read-only and prove it is a usable BeanBoss DB.

    Returns the per-table row counts (the restore's verification
    baseline). Raises BackupError for anything that is not a fully
    migrated, integrity-checked database.
    """
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    except sqlite3.Error as exc:
        raise BackupError(409, "backup_unreadable", f"Backup is not a readable database: {exc}") from None
    try:
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise BackupError(409, "backup_unreadable", f"Backup failed integrity check: {integrity}.")
        try:
            revision = conn.execute("SELECT version_num FROM alembic_version").fetchone()
        except sqlite3.OperationalError:
            revision = None
        if revision is None:
            raise BackupError(409, "backup_unreadable", "Backup carries no migrations; refusing to restore it.")
        return _row_counts(conn)
    except BackupError:
        raise
    except sqlite3.Error as exc:
        raise BackupError(409, "backup_unreadable", f"Backup is missing the workspace schema: {exc}") from None
    finally:
        conn.close()


def _clear_wal(db_file: str) -> None:
    for suffix in ("-wal", "-shm"):
        path = db_file + suffix
        if os.path.exists(path):
            os.remove(path)


def _roll_back(db_file: str, aside: str) -> bool:
    """Put the live database back from the aside copy (best effort)."""
    if not os.path.exists(aside):
        return False
    try:
        _clear_wal(db_file)
        shutil.copy2(aside, db_file)
        return True
    finally:
        if os.path.exists(aside):
            os.remove(aside)


def restore_backup(name: str) -> dict:
    """Replace the live database with a backup, verified before and after.

    The live file is checkpointed and kept aside first; if the
    post-restore verification fails (or the replacement errors), the
    previous database is restored from the aside copy, so a failed
    restore leaves the database unchanged.
    """
    path = _backup_path(name)
    expected = _verify_db_file(path)  # verify BEFORE touching anything

    db_file = database.db_path()
    aside = db_file + ".pre-restore"
    conn = database.connect()
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")  # main file is complete
    finally:
        conn.close()

    try:
        if os.path.exists(aside):
            os.remove(aside)
        shutil.copy2(db_file, aside)  # safety copy of the current state
        _clear_wal(db_file)
        shutil.copy2(path, db_file)

        live = _verify_db_file(db_file)
        if live != expected:
            raise BackupError(
                409,
                "restore_verification_failed",
                "Post-restore verification failed; the previous database was kept.",
            )
        # VACUUM INTO snapshots are in rollback (delete) journal mode, but
        # the service runs WAL. Switch the live database back to WAL now -
        # while this request is the only actor - so no later request has to
        # perform the exclusive mode switch and risk a "database is locked"
        # failure (a switch needs every other connection to be closed).
        conn = database.connect()
        conn.close()
        os.remove(aside)
    except BackupError:
        _roll_back(db_file, aside)
        raise
    except Exception:
        _roll_back(db_file, aside)
        raise

    observability.log_event(
        observability.logging.INFO, "backup_restored", backup=name, tables=expected
    )
    return {"name": name, "tables": expected}
