"""Account endpoints (User Login epic, task E39.6; docs/auth/DESIGN.md §5).

GET /accounts - the login roster, TRIMMED to {id, login, display_name, email}.
Password hashes never leave the service: not in a response, not in a log
line, not in the audit trail. Logins are quasi-public (firstname.lastname)
and power the People view's account badges, so every signed-in role may read
the list.
"""
from __future__ import annotations

from fastapi import APIRouter

from backend import database

router = APIRouter(prefix="/accounts", tags=["accounts"])

#: The only columns this endpoint may ever select (a regression guard: adding
#: password_hash here would be the exact leak DESIGN.md §9 forbids).
VISIBLE_COLUMNS = "id, login, display_name, email"


@router.get("")
def list_accounts() -> list[dict]:
    conn = database.connect()
    try:
        rows = conn.execute(
            f"SELECT {VISIBLE_COLUMNS} FROM accounts ORDER BY login"
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()