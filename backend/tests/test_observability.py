"""Observability tests: readiness, structured log lines, and stable error
codes (task-observability). Run: python3 -m pytest backend/tests -q
"""
from __future__ import annotations

import io
import json
import logging
import os
import sqlite3

import pytest
from backend import database, observability
from backend.api import app
from fastapi.testclient import TestClient

from test_api import seed, task, team


def _lines(stream_text: str) -> list[dict]:
    out = []
    for line in stream_text.splitlines():
        line = line.strip()
        if line:
            out.append(json.loads(line))
    return out


def _request_lines(stream_text: str, path: str) -> list[dict]:
    return [
        l
        for l in _lines(stream_text)
        if l.get("event") == "request" and l.get("path") == path
    ]


@pytest.fixture()
def log_capture():
    """Capture the service logger's JSON output into an in-memory stream.

    The app's lifespan configured the logger at TestClient startup; this
    fixture re-points it at a StringIO for the duration of the test.
    """
    stream = io.StringIO()
    logger = logging.getLogger(observability.LOGGER_NAME)
    previous = list(logger.handlers)
    logger.handlers = [observability.JsonLogHandler(stream)]
    yield stream
    logger.handlers = previous


# --- readiness ---------------------------------------------------------------

def test_ready_ok(client):
    resp = client.get("/api/v1/health/ready")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ready"
    assert body["migration"]  # the applied revision is reported


def test_ready_reports_not_ready_until_restored(client):
    path = database.db_path()
    # Corrupt case 1: the database file itself is gone.
    for suffix in ("", "-wal", "-shm"):
        if os.path.exists(path + suffix):
            os.remove(path + suffix)
    resp = client.get("/api/v1/health/ready")
    assert resp.status_code == 503
    assert resp.json()["code"] == "not_ready"
    assert "database file missing" in resp.json()["reasons"]
    # Restoring the file (migrations re-applied) makes it ready again.
    database.run_migrations()
    resp = client.get("/api/v1/health/ready")
    assert resp.status_code == 200 and resp.json()["status"] == "ready"


def test_ready_missing_migrations(client):
    path = database.db_path()
    for suffix in ("", "-wal", "-shm"):
        if os.path.exists(path + suffix):
            os.remove(path + suffix)
    sqlite3.connect(path).close()  # empty file, no tables, no alembic_version
    resp = client.get("/api/v1/health/ready")
    assert resp.status_code == 503
    assert resp.json()["code"] == "not_ready"
    assert "no migrations applied" in resp.json()["reasons"]
    database.run_migrations()  # leave the fixture's database usable


# --- structured log lines ------------------------------------------------------

def test_log_line_on_200(client, log_capture):
    resp = client.get("/api/v1/health")
    assert resp.status_code == 200
    lines = _request_lines(log_capture.getvalue(), "/api/v1/health")
    assert len(lines) == 1
    line = lines[0]
    assert line["method"] == "GET"
    assert line["status"] == 200
    assert isinstance(line["duration_ms"], (int, float))
    assert "code" not in line  # successes carry no error code
    assert line["level"] == "INFO"


def test_log_line_on_409_blocked_and_body_code(client, log_capture):
    seed(client)
    client.post("/api/v1/tasks", json=task(id="task-b", title="B", depends_on=["task-a"]))
    resp = client.patch(
        "/api/v1/tasks/task-b",
        json=task(id="task-b", title="B", status="done", depends_on=["task-a"]),
    )
    assert resp.status_code == 409
    assert resp.json()["code"] == "task_blocked"
    line = _request_lines(log_capture.getvalue(), "/api/v1/tasks/task-b")[-1]
    assert line["method"] == "PATCH"
    assert line["status"] == 409
    assert line["code"] == "task_blocked"
    assert line["level"] == "WARNING"


def test_log_line_on_422_invalid_payload(client, log_capture):
    seed(client)
    resp = client.post("/api/v1/tasks", json={**task(id="task-b", title="B"), "status": "nope"})
    assert resp.status_code == 422
    assert resp.json()["code"] == "invalid_payload"
    line = _request_lines(log_capture.getvalue(), "/api/v1/tasks")[-1]
    assert line["status"] == 422 and line["code"] == "invalid_payload"


def test_error_codes_404_and_duplicate(client):
    seed(client)
    missing = client.get("/api/v1/tasks/task-nope")
    assert missing.status_code == 404 and missing.json()["code"] == "not_found"
    dup = client.post("/api/v1/teams", json=team())
    assert dup.status_code == 409 and dup.json()["code"] == "duplicate_id"
    cyc = client.patch("/api/v1/tasks/task-a", json=task(title="First", depends_on=["task-a"]))
    # self-dependency is a 1-node cycle: the no-cycle trigger fires first
    assert cyc.status_code == 409 and cyc.json()["code"] == "dependency_cycle"


def test_member_referenced_code(client):
    seed(client)
    resp = client.delete("/api/v1/members/member-a")
    assert resp.status_code == 409 and resp.json()["code"] == "member_referenced"


def test_startup_log_line(tmp_path, monkeypatch):
    """The lifespan logs service_started with the applied migration revision."""
    stream = io.StringIO()
    logger = logging.getLogger(observability.LOGGER_NAME)
    previous = list(logger.handlers)
    logger.handlers = [observability.JsonLogHandler(stream)]
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "startup.db"))
    try:
        with TestClient(app):
            pass
    finally:
        logger.handlers = previous
    lines = [l for l in _lines(stream.getvalue()) if l.get("event") == "service_started"]
    assert len(lines) == 1
    assert lines[0]["migration"]  # the revision at head
    assert lines[0]["db"] == str(tmp_path / "startup.db")
