"""BeanBoss API - the FastAPI service layer.

The browser (Next.js) calls this REST API for every CRUD operation; the
service owns persistence (SQLite, via the DDL in src/lib/persistence/
schema.sql), validation (the Pydantic wire models in schema/models.py),
and the business rules (activity feed, progress sync, dependency DAG,
assignee rules). Run from the repository root:

    uv run python -m backend.serve    # host/port from backend/config.yaml

Observability (backend/observability.py): one structured JSON log line per
request (method, path, status, duration, error code) plus lifecycle events;
GET /api/v1/health is liveness, GET /api/v1/health/ready checks the database;
every error body carries a stable machine-readable code.
"""
from __future__ import annotations

import os
import sqlite3
import sys
import time
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.encoders import jsonable_encoder

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)  # make `schema` and `backend` importable

from backend import config, database, observability, realtime  # noqa: E402
from backend import authz  # noqa: E402
from backend.routers import (  # noqa: E402
    accounts,
    activities,
    auth,
    backups,
    comments,
    events,
    labels,
    members,
    projects,
    stories,
    tasks,
    teams,
    workspace,
    workspaces,
)
from schema import models  # noqa: E402


def migration_head() -> str | None:
    """The latest revision in backend/migrations (alembic script directory)."""
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    cfg = Config(os.path.join(ROOT, "alembic.ini"))
    cfg.set_main_option("script_location", os.path.join(ROOT, "backend", "migrations"))
    return ScriptDirectory.from_config(cfg).get_current_head()


@asynccontextmanager
async def lifespan(_: FastAPI):
    import asyncio

    observability.configure_logging()
    database.run_migrations()
    head = migration_head()
    revision = database.current_revision()
    observability.log_event(
        observability.logging.INFO, "service_started",
        db=database.db_path(), migration=revision, migration_head=head,
    )
    if revision != head:
        observability.log_event(
            observability.logging.WARNING, "migrations_outdated",
            migration=revision, migration_head=head,
        )
    app.state.migration_head = head
    backup_task = asyncio.create_task(_scheduled_backup_loop())
    yield
    backup_task.cancel()


async def _scheduled_backup_loop() -> None:
    """Background task: a VACUUM INTO snapshot on a fixed interval."""
    import asyncio

    import backend.backups as backup_module

    interval = max(1, config.backup_interval_minutes()) * 60
    while True:
        await asyncio.sleep(interval)
        try:
            info = await asyncio.to_thread(backup_module.create_backup)
            observability.log_event(
                observability.logging.INFO, "backup_created", backup=info["name"], scheduled=True
            )
        except Exception:
            observability.log_event(
                observability.logging.ERROR, "backup_failed", scheduled=True,
            )


app = FastAPI(
    title="BeanBoss API",
    version=models.SCHEMA_VERSION,
    description=(
        "REST service for the BeanBoss dashboard. The browser performs every "
        "CRUD operation through this API; the service persists the workspace "
        "to SQLite and enforces the business rules (required project/story "
        "links, dependency DAG, activity feed, derived progress). Bodies use the "
        "workspace wire format (snake_case, see docs/DATA_MODEL_DESIGN.md). "
        "Errors carry a stable machine-readable code; logs are structured "
        "JSON (see docs/DB_DESIGN.md, section 3.6)."
    ),
    lifespan=lifespan,
    # EVERY route under /api/v1/ requires a session (backend/authz.py): the
    # dependency is installed app-wide with a fail-closed allowlist, so a new
    # router is protected by default and forgetting a per-route dependency
    # cannot open a hole. The health probes, the three open auth endpoints
    # (login / forgot-password / reset-password) and FastAPI's own meta routes
    # (/docs, /openapi.json) are the only unauthenticated surface
    # (docs/auth/DESIGN.md §5).
    dependencies=[Depends(authz.require_session)],
)

# CORS is configured in backend/config.yaml (server.cors): an EXPLICIT origin
# allowlist, because the service carries a session cookie. A wildcard
# ("allow_origin_regex: .*") combined with allow_credentials would echo any
# origin - including a malicious page's - on a credentialed response.
#
# Since the User Login cutover the API carries a session cookie, so
# allow_credentials is on and the client sends credentials: 'include'
# (docs/auth/DESIGN.md §8-§9): the cookie is HttpOnly + SameSite=Lax, so it
# never rides a cross-site request, and the API is JSON-only.
_ALLOWED_ORIGINS = config.cors_allow_origins()
_MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

app.add_middleware(
    CORSMiddleware,
    allow_origins=_ALLOWED_ORIGINS,
    allow_credentials=config.cors_allow_credentials(),
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def origin_guard(request: Request, call_next):
    """Defence in depth for the cookie session (security review, P0).

    SameSite=Lax already stops the session cookie riding a cross-site request
    and the CORS allowlist stops a foreign page *reading* the response, but a
    browser always sends Origin on a cross-origin mutation - so checking it
    here closes the gap between those two mechanisms.

    A request carrying no Origin at all is a non-browser client (curl, the
    test suite, a script): it is allowed through, because the session cookie -
    not the Origin header - is what authenticates it, and rejecting Origin-less
    mutations would break every non-browser caller for no security gain.
    """
    if request.method in _MUTATING_METHODS:
        origin = request.headers.get("origin")
        if origin is not None and origin not in _ALLOWED_ORIGINS:
            return JSONResponse(
                status_code=403,
                content={"error": {
                    "message": "Origin is not in the allowlist.",
                    "type": "invalid_request_error",
                    "code": "origin_not_allowed",
                }},
            )
    return await call_next(request)

app.include_router(auth.router, prefix="/api/v1")
app.include_router(workspaces.router, prefix="/api/v1")
app.include_router(accounts.router, prefix="/api/v1")
app.include_router(tasks.router, prefix="/api/v1")
app.include_router(projects.router, prefix="/api/v1")
app.include_router(stories.router, prefix="/api/v1")
app.include_router(teams.router, prefix="/api/v1")
app.include_router(members.router, prefix="/api/v1")
app.include_router(labels.router, prefix="/api/v1")
app.include_router(comments.router, prefix="/api/v1")
app.include_router(activities.router, prefix="/api/v1")
app.include_router(workspace.router, prefix="/api/v1")
app.include_router(events.router, prefix="/api/v1")
app.include_router(backups.router, prefix="/api/v1")


# ---------------------------------------------------------------------------
# Observability: one structured JSON log line per request
# ---------------------------------------------------------------------------

@app.middleware("http")
async def request_logging_middleware(request: Request, call_next):
    start = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        # Re-raised to the server-error handler below (which answers 500);
        # log the failure here so the line exists either way.
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        observability.log_request(request.method, request.url.path, 500, duration_ms, "internal_error")
        raise
    duration_ms = round((time.perf_counter() - start) * 1000, 1)
    code = getattr(request.state, "error_code", None) if response.status_code >= 400 else None
    observability.log_request(request.method, request.url.path, response.status_code, duration_ms, code)
    return response


@app.middleware("http")
async def realtime_broadcast_middleware(request: Request, call_next):
    """Real-time updates: after every successful workspace mutation, tell
    all connected SSE clients to resync (backend/realtime.py). Reads are
    never broadcast; failed mutations (4xx/5xx) changed nothing."""
    response = await call_next(request)
    path = request.url.path
    if (
        request.method in {"POST", "PATCH", "DELETE"}
        and response.status_code < 400
        and path.startswith("/api/v1/")
        and not path.startswith("/api/v1/events")
    ):
        realtime.broadcast()
    return response


# ---------------------------------------------------------------------------
# Meta: liveness + readiness
# ---------------------------------------------------------------------------

@app.get("/api/v1/health", tags=["meta"])
def health() -> dict[str, str]:
    """Liveness: the process answers. (Cheap - no database access.)"""
    return {"status": "ok"}


@app.get("/api/v1/health/ready", tags=["meta"])
def ready(request: Request):
    """Readiness: the database file exists and its migrations are at head."""
    path = database.db_path()
    reasons: list[str] = []
    if not os.path.exists(path):
        reasons.append("database file missing")
    else:
        revision = database.current_revision()
        head = getattr(app.state, "migration_head", None)
        if revision is None:
            reasons.append("no migrations applied")
        elif head is not None and revision != head:
            reasons.append(f"migrations out of date (applied {revision}, head {head})")
    if reasons:
        request.state.error_code = "not_ready"
        return JSONResponse(
            status_code=503,
            content={"code": "not_ready", "detail": "Service is not ready: " + "; ".join(reasons) + ".", "reasons": reasons},
        )
    return {"status": "ready", "db": path, "migration": database.current_revision()}


# ---------------------------------------------------------------------------
# Error handling: every error body carries a stable machine-readable code
# ---------------------------------------------------------------------------

@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    code = getattr(exc, "code", None) or observability.DEFAULT_CODE_BY_STATUS.get(exc.status_code, "error")
    request.state.error_code = code
    return JSONResponse(status_code=exc.status_code, content={"code": code, "detail": exc.detail})


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    request.state.error_code = "invalid_payload"
    try:
        detail = jsonable_encoder(exc.errors())
    except Exception:
        detail = str(exc)
    return JSONResponse(status_code=422, content={"code": "invalid_payload", "detail": detail})


@app.exception_handler(sqlite3.IntegrityError)
async def integrity_error(request: Request, exc: sqlite3.IntegrityError) -> JSONResponse:
    """Safety net: any constraint violation not mapped by a router becomes a
    readable 409 instead of a 500, classified by the shared mapper so the
    body code and the request-log code agree."""
    code, detail = observability.integrity_code_detail(exc)
    request.state.error_code = code
    return JSONResponse(status_code=409, content={"code": code, "detail": detail})


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Last line of defense: a 500 with a stable code, and a structured log
    line identifying where it happened (no request bodies in the log)."""
    observability.log_event(
        observability.logging.ERROR, "unhandled_error",
        method=request.method, path=request.url.path, error_type=type(exc).__name__,
    )
    return JSONResponse(
        status_code=500,
        content={"code": "internal_error", "detail": "Internal server error."},
    )
