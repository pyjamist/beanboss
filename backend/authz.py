"""Authentication dependency + the ACL matrix (User Login epic, task E39.6).

Contract: ``docs/auth/DESIGN.md`` §5 (the endpoint map), §6 (the ACL matrix),
§7 (tenancy mechanics). Two concerns, one module:

1. **The session dependency** (``require_session``), installed app-wide in
   ``api.py`` with a fail-closed allowlist: anything under ``/api/v1/`` needs
   a valid session except the health probes and the three open auth
   endpoints. A new router is therefore protected by default - forgetting a
   per-route dependency cannot open a hole. It resolves
   session -> account -> active workspace -> ``Member.role`` (decision D1:
   per request, so logout, role changes and resets take effect immediately)
   and slides the session expiry.

2. **The ACL helpers** the routers call: ``require_manager``,
   ``require_task_write``, ``require_comment_delete``, … Every denial is one
   of the stable coded errors - 401 ``authentication_required``, 403
   ``permission_denied``, 403 ``no_workspace_membership``.

The role model is two-valued (``manager`` / ``developer``); a Developer is
"own tasks" scoped (D3) and may never write entities, delete tasks, or touch
the admin surface. The UI mirrors this matrix (FRONTEND.md §6) but the server
is the only enforcer.
"""
from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from typing import Any

from fastapi import Request

from backend import database, sessions
from backend.observability import CodedHTTPException

#: The only unauthenticated ``/api/v1/`` routes (DESIGN.md §5). Everything
#: else under the API prefix requires a session; paths outside the prefix
#: (FastAPI's own /docs, /openapi.json, …) are framework meta and stay open.
OPEN_API_PATHS = frozenset(
    {
        "/api/v1/health",
        "/api/v1/health/ready",
        "/api/v1/auth/login",
        "/api/v1/auth/forgot-password",
        "/api/v1/auth/reset-password",
        # First-run bootstrap (migration 0016 emptied the seeded workspace, so
        # a fresh install has no account to authenticate WITH). Open by
        # necessity, and self-limiting: the handler answers 409 once any
        # account exists, so this cannot be used to mint a second owner.
        "/api/v1/auth/bootstrap",
    }
)

#: Authenticated, but NOT membership-required (DESIGN.md §5's two tiers):
#: ``/auth/me`` is how the browser learns it is signed in - including the
#: "signed in but no workspace" state FRONTEND.md §1 renders - and logout must
#: work from that state too. Every other /api/v1 route requires a Member row
#: in the active workspace (403 ``no_workspace_membership``, §7).
SESSION_ONLY_PATHS = frozenset(
    {"/api/v1/auth/me", "/api/v1/auth/logout"}
)

SIGN_IN_REQUIRED = "Sign in to continue."
NO_MEMBERSHIP = "This account is not a member of any workspace."
MANAGER_ONLY = "This action requires the Manager role."
OWN_TASKS_ONLY = "You can only change tasks assigned to you."
OWN_COMMENT_ONLY = "You can only change or delete your own comments."
SELF_ROLE_CHANGE = "You can't change your own role."
ASSIGNEE_DEMOTION_BLOCKED = "Reassign the workspace assignee first."


@dataclass(frozen=True)
class Principal:
    """Who is making the request, in the workspace it is making it in.

    The workspace fields are None only for the two session-only paths
    (``SESSION_ONLY_PATHS``) reached by an account with no memberships; every
    data route resolves a real Principal or is refused before the handler runs.
    """

    account_id: str
    login: str
    display_name: str
    workspace_id: str | None
    member_id: str | None
    role: str | None

    @property
    def is_manager(self) -> bool:
        return self.role == "manager"


def is_open_path(path: str) -> bool:
    """Whether a request path is reachable without a session."""
    return path in OPEN_API_PATHS or not path.startswith("/api/v1/")


def resolve(
    conn: sqlite3.Connection,
    token: str | None,
    *,
    require_membership: bool = True,
) -> tuple[Principal, sqlite3.Row, sqlite3.Row]:
    """The (principal, account row, session row) for a cookie token.

    Raises the coded errors rather than returning None, so the dependency and
    the auth endpoints fail the same way. With ``require_membership=False`` a
    membership-less account still resolves - to a Principal whose workspace
    fields are None (the "signed in, no workspace" state).
    """
    session_row = sessions.resolve_session(conn, token)
    if session_row is None:
        raise CodedHTTPException(401, "authentication_required", SIGN_IN_REQUIRED)
    account = sessions.get_account(conn, session_row["account_id"])
    if account is None:
        # The account row vanished under a live session: the session dies too.
        with conn:
            sessions.delete_session(conn, session_row["id"])
        raise CodedHTTPException(401, "authentication_required", SIGN_IN_REQUIRED)
    listed = sessions.memberships(conn, account["id"])
    if not listed:
        if require_membership:
            # A valid session but no workspace: authenticated, not authorized
            # (DESIGN.md §7 - the UI shows its "no workspace access" state).
            raise CodedHTTPException(403, "no_workspace_membership", NO_MEMBERSHIP)
        return (
            Principal(
                account_id=account["id"],
                login=account["login"],
                display_name=account["display_name"],
                workspace_id=None,
                member_id=None,
                role=None,
            ),
            account,
            session_row,
        )
    active = sessions.active_workspace_id(listed, session_row["active_workspace_id"])
    membership = next((m for m in listed if m["workspace_id"] == active), listed[0])
    principal = Principal(
        account_id=account["id"],
        login=account["login"],
        display_name=account["display_name"],
        workspace_id=membership["workspace_id"],
        member_id=membership["member_id"],
        role=membership["role"],
    )
    return principal, account, session_row


def require_session(request: Request) -> Principal | None:
    """The app-wide session dependency (``api.py`` installs it).

    Returns None for the open paths and the framework's meta routes; every
    other request under ``/api/v1/`` gets a Principal or a coded 401/403.
    The session's expiry slides here - the one place every authenticated
    request passes through.
    """
    path = request.url.path
    if is_open_path(path):
        return None
    conn = database.connect()
    try:
        principal, account, session_row = resolve(
            conn,
            request.cookies.get(sessions.cookie_name()),
            require_membership=path not in SESSION_ONLY_PATHS,
        )
        sessions.touch_session(conn, session_row)
        # Stashed for the endpoints that need the raw rows (workspace
        # activation updates THIS session; /auth/me answers the account).
        request.state.principal = principal
        request.state.account_row = account
        request.state.session_row = session_row
        return principal
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# The ACL matrix (DESIGN.md §6) - the routers call these; nothing else decides
# ---------------------------------------------------------------------------


def _column(entity: Any, name: str) -> Any:
    """Read one field from a mapped row or a raw ``sqlite3.Row``."""
    if hasattr(entity, "keys"):  # sqlite3.Row
        return dict(entity).get(name)
    return entity.get(name)


def require_manager(principal: Principal | None) -> None:
    """Entity writes, role changes, the workspace assignee, backups and task
    deletes: Manager-only."""
    if principal is None or not principal.is_manager:
        raise CodedHTTPException(403, "permission_denied", MANAGER_ONLY)


def require_task_write(principal: Principal | None, task: dict) -> None:
    """Editing a task: a Manager may edit any; a Developer only the tasks
    assigned to them. Unassigned tasks are Manager-only - no one "is" the
    assignee, so the own-tasks rule never matches them (DESIGN.md §6)."""
    if principal is None:
        raise CodedHTTPException(401, "authentication_required", SIGN_IN_REQUIRED)
    if principal.is_manager:
        return
    assignee = _column(task, "assignee_id")
    if assignee is None or assignee != principal.member_id:
        raise CodedHTTPException(403, "permission_denied", OWN_TASKS_ONLY)


def require_comment_write(principal: Principal | None, comment: dict) -> None:
    """Changing or deleting a comment: a Manager any; a Developer only their
    own (DESIGN.md §6 - "Delete comment | ✓ any | only their own"; the edit
    path follows the same rule, flagged for the doc sync)."""
    if principal is None:
        raise CodedHTTPException(401, "authentication_required", SIGN_IN_REQUIRED)
    if principal.is_manager:
        return
    if _column(comment, "author_id") != principal.member_id:
        raise CodedHTTPException(403, "permission_denied", OWN_COMMENT_ONLY)


def require_reaction_delete(principal: Principal | None, reaction: dict) -> None:
    """Removing your own reaction is the toggle-off path; another person's is
    theirs to remove (a Manager may clean up). The matrix grants reaction
    toggling to both roles and is silent on deleting someone else's - flagged
    for the doc sync (E39.8)."""
    if principal is None:
        raise CodedHTTPException(401, "authentication_required", SIGN_IN_REQUIRED)
    if principal.is_manager:
        return
    if _column(reaction, "author_id") != principal.member_id:
        raise CodedHTTPException(403, "permission_denied", OWN_COMMENT_ONLY)


def require_role_change(principal: Principal | None, member_id: str) -> None:
    """Manager-only, and never your own (flagged #9 - the UI row is inert
    with this title)."""
    require_manager(principal)
    if principal is not None and member_id == principal.member_id:
        raise CodedHTTPException(403, "permission_denied", SELF_ROLE_CHANGE)