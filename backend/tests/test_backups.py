"""Backup and restore: VACUUM INTO snapshots, retention, and the
verify-before-commit restore (a failed restore leaves the database
unchanged). Run: python3 -m pytest backend/tests -q
"""
from __future__ import annotations

import os

import pytest

from backend import config
from backend.tests.test_api import seed, task


@pytest.fixture(autouse=True)
def _backup_dir(tmp_path, monkeypatch):
    """Point the backup directory at the test's temp area (the shared
    conftest client fixture supplies the temp BEANBOSS_DB alongside)."""
    monkeypatch.setattr(config, "backup_dir", lambda: str(tmp_path / "backups"))


# ---------------------------------------------------------------------------
# create / list / delete
# ---------------------------------------------------------------------------

def test_create_and_list_backups(client):
    seed(client)
    created = client.post("/api/v1/backups")
    assert created.status_code == 201, created.text
    info = created.json()
    assert info["name"].startswith("beanboss-") and info["name"].endswith(".db")
    assert info["size_bytes"] > 0
    listed = client.get("/api/v1/backups").json()
    assert [b["name"] for b in listed] == [info["name"]]
    assert os.path.exists(os.path.join(config.backup_dir(), info["name"]))


def test_delete_backup(client):
    seed(client)
    name = client.post("/api/v1/backups").json()["name"]
    assert client.delete(f"/api/v1/backups/{name}").status_code == 204
    assert client.get("/api/v1/backups").json() == []
    again = client.delete(f"/api/v1/backups/{name}")
    assert again.status_code == 404 and again.json()["code"] == "not_found"


def test_backup_name_is_validated(client):
    # A single path segment that does not match the backup naming rule:
    # the regex (no '/' in the allowed charset) is what makes path
    # traversal impossible, so it is the security boundary under test.
    resp = client.post("/api/v1/backups/evil.db/restore")
    assert resp.status_code == 422 and resp.json()["code"] == "invalid_backup_name"


# ---------------------------------------------------------------------------
# restore
# ---------------------------------------------------------------------------

def test_restore_round_trip(client):
    """A backup taken at T restores a later-deleted task back to state T."""
    seed(client)
    marker = client.post("/api/v1/tasks", json=task(id="task-marker", title="Marker"))
    assert marker.status_code == 201
    backup = client.post("/api/v1/backups").json()["name"]

    assert client.delete("/api/v1/tasks/task-marker").status_code == 204
    assert all(t["id"] != "task-marker" for t in client.get("/api/v1/tasks").json())

    restored = client.post(f"/api/v1/backups/{backup}/restore")
    assert restored.status_code == 200, restored.text
    assert restored.json()["tables"]["tasks"] == 2  # seed task + marker
    titles = [t["id"] for t in client.get("/api/v1/tasks").json()]
    assert "task-marker" in titles


def test_restore_corrupt_backup_leaves_database_unchanged(client):
    seed(client)
    backup = client.post("/api/v1/backups").json()["name"]
    before = client.get("/api/v1/tasks").json()

    with open(os.path.join(config.backup_dir(), backup), "wb") as handle:
        handle.write(b"this is not a database")
    resp = client.post(f"/api/v1/backups/{backup}/restore")
    assert resp.status_code == 409 and resp.json()["code"] == "backup_unreadable"
    assert client.get("/api/v1/tasks").json() == before  # unchanged
    assert not os.path.exists(config.db_path() + ".pre-restore")  # no litter left


def test_restore_unknown_backup_is_404(client):
    seed(client)
    resp = client.post("/api/v1/backups/beanboss-does-not-exist.db/restore")
    assert resp.status_code == 404 and resp.json()["code"] == "not_found"


def test_legacy_prefixed_backup_name_is_rejected(client):
    # The pre-rebrand backup prefix was retired: such a name fails the
    # filename guard (422) rather than resolving to a missing file (404).
    seed(client)
    resp = client.post("/api/v1/backups/legacy-does-not-exist.db/restore")
    assert resp.status_code == 422 and resp.json()["code"] == "invalid_backup_name"


def test_retention_prunes_old_backups(client, monkeypatch):
    seed(client)
    monkeypatch.setattr(config, "backup_retention", lambda: 2)
    for i in range(4):
        assert client.post("/api/v1/backups").status_code == 201
    listed = client.get("/api/v1/backups").json()
    assert len(listed) == 2
    names = [b["name"] for b in listed]
    assert names == sorted(names, reverse=True)  # newest first
