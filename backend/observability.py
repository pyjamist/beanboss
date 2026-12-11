"""Observability for the BeanBoss API.

The service owns the data and every write, so it is debuggable like a product:

- **Structured JSON logs** - one JSON object per line on stdout. Request
  lines carry method, path, status, duration, and (for failures) the stable
  error code; lifecycle lines cover startup, migrations, and unhandled errors.
- **Readiness** - ``GET /api/v1/health/ready`` checks the database (file
  present, migrations at head) and answers 503 ``not_ready`` otherwise, while
  ``GET /api/v1/health`` stays a cheap liveness probe.
- **Stable error codes** - every error body carries a machine-readable
  ``code`` alongside the human ``detail``; the same code appears in the
  request log line, so a failure is identifiable in the logs by method,
  path, status, and code in a single line.

No log line carries tokens, payment data, or request bodies: only the
whitelisted fields below are ever emitted.
"""
from __future__ import annotations

import json
import logging
import sqlite3
import sys
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException

LOGGER_NAME = "beanboss"

#: Fallback code per status when an error did not carry an explicit one.
DEFAULT_CODE_BY_STATUS: dict[int, str] = {
    400: "bad_request",
    404: "not_found",
    409: "conflict",
    422: "invalid_payload",
    500: "internal_error",
    503: "not_ready",
}


class CodedHTTPException(HTTPException):
    """An HTTP error carrying a stable machine-readable ``code``."""

    def __init__(self, status_code: int, code: str, detail: str) -> None:
        super().__init__(status_code=status_code, detail=detail)
        self.code = code


def integrity_code_detail(exc: sqlite3.IntegrityError) -> tuple[str, str]:
    """Shape the DDL's constraint errors into ``(code, readable 409 message)``.

    Single source of truth for the constraint-class mapping: every router
    catch-all and the app-level safety net route through this, so a
    violation can never read as the wrong class (e.g. everything as
    duplicate_id). Most-specific trigger phrases first - the DDL's named
    triggers and CHECKs embed exactly these strings.
    """
    text = str(exc)
    if "parent cycle" in text:
        return "task_cycle", "The change would create a sub-task cycle."
    if "own parent" in text:
        return "self_parent", "A task cannot be its own parent."
    if "cycle" in text:
        return "dependency_cycle", "The change would create a dependency cycle."
    if "task_id <> depends_on_id" in text:
        return "self_dependency", "A task cannot depend on itself."
    if "UNIQUE constraint" in text:
        return "duplicate_id", "An entity with this id already exists."
    if "FOREIGN KEY" in text:
        return "unknown_reference", "A referenced entity does not exist."
    return "constraint_violated", "A database constraint was violated."


class JsonLogHandler(logging.Handler):
    """One JSON object per line; only whitelisted fields are emitted."""

    def __init__(self, stream: Any = None) -> None:
        super().__init__()
        self.stream = stream if stream is not None else sys.stdout

    def emit(self, record: logging.LogRecord) -> None:
        try:
            payload: dict[str, Any] = {
                "ts": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "level": record.levelname,
                "event": getattr(record, "event", record.getMessage()),
            }
            for key in getattr(record, "fields", ()):
                value = getattr(record, key)
                if value is not None:
                    payload[key] = value
            self.stream.write(json.dumps(payload, ensure_ascii=False) + "\n")
            self.stream.flush()
        except Exception:  # logging must never take the service down
            self.handleError(record)


def configure_logging(stream: Any = None) -> None:
    """Attach the JSON handler to the service logger.

    Idempotent: when a handler is already attached (e.g. a test capture, or
    a prior call), the existing configuration is kept.
    """
    logger = logging.getLogger(LOGGER_NAME)
    if logger.handlers:
        return
    logger.setLevel(logging.INFO)
    logger.handlers = [JsonLogHandler(stream)]
    logger.propagate = False


def _logger() -> logging.Logger:
    return logging.getLogger(LOGGER_NAME)


def log_event(level: int, event: str, **fields: Any) -> None:
    """Log a lifecycle line (service_started, unhandled_error, ...)."""
    _logger().log(level, event, extra={"event": event, "fields": tuple(fields), **fields})


def log_request(method: str, path: str, status: int, duration_ms: float, code: str | None = None) -> None:
    """Log one request line: method, path, status, duration, and code on failure."""
    level = logging.WARNING if status >= 400 else logging.INFO
    log_event(level, "request", method=method, path=path, status=status, duration_ms=duration_ms, code=code)
