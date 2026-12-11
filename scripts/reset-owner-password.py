#!/usr/bin/env python3
"""Local-admin recovery: set one account's password, outside the OTP flow.

WHY THIS EXISTS
    Migration 0013 seeded four accounts sharing one default password whose
    VALUE is deliberately recorded nowhere in this repo - only the argon2id
    hashes. Migration 0016 then re-baselined the initial workspace to EMPTY,
    but only for a database that has never had a session, so an install that
    upgraded through 0013 keeps those four accounts.

    On such a database the first-run bootstrap is unavailable (it answers 409
    once any account exists) and the shared password is unknown, so an operator
    is locked out. The normal way back is forgot-password, which needs the OTP
    code - and that code is only readable from the service log while
    ``auth.log_otp_codes`` is on. With the hardened posture (the flag off, as
    it should be anywhere the log is collected) there is no path at all.

TRUST MODEL
    This is a LOCAL ADMIN tool, not an application feature. Running it requires
    read-write access to the database file, which already grants full control
    of the data (SECURITY.md, "Scope and trust model"). It therefore escalates
    nothing: it cannot be used by someone who does not already own the machine.

    It hashes through the application's own ``sessions.hash_password`` (argon2id)
    rather than accepting a pre-hashed value, and it invalidates the account's
    sessions and clears its throttle rows, mirroring ``POST /auth/reset-password``.
    AGENTS.md forbids hand-editing the live database; this is a purpose-built,
    reviewed tool that does one documented thing rather than an ad-hoc SQL edit -
    but it is still a direct write, so prefer the forgot-password flow whenever
    the code is reachable.

USAGE
    The password is read from a terminal prompt or from stdin, never from an
    argument (argv is visible in the process list and in shell history) and
    never echoed:

        python3 scripts/reset-owner-password.py --login bean.boss
        printf '%s' "$NEW_PASSWORD" | python3 scripts/reset-owner-password.py \
            --login bean.boss --password-stdin

    The database is the one config.db_path() resolves - honouring BEANBOSS_DB -
    so it can be rehearsed against a copy first:

        BEANBOSS_DB=/tmp/copy.db python3 scripts/reset-owner-password.py --login bean.boss
"""
from __future__ import annotations

import argparse
import getpass
import os
import sys

# Make the repository root importable when this is run by path.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend import database, sessions  # noqa: E402
from backend.events import utcnow_z  # noqa: E402


def _read_password(need_confirmation: bool) -> str:
    """Read the new password without echoing it and without putting it in argv."""
    if sys.stdin.isatty():
        first = getpass.getpass("New password: ")
        if need_confirmation:
            second = getpass.getpass("Confirm password: ")
            if first != second:
                print("error: the two entries do not match.", file=sys.stderr)
                raise SystemExit(2)
        return first
    # Piped input (CI, or a secrets manager): take it whole, strip one newline.
    return sys.stdin.read().rstrip("\n")

def main() -> int:
    parser = argparse.ArgumentParser(
        description="Reset one account's password on this machine (local admin).",
    )
    parser.add_argument("--login", required=True, help="the account's login name")
    parser.add_argument(
        "--password-stdin",
        action="store_true",
        help="read the new password from stdin instead of a terminal prompt",
    )
    parser.add_argument(
        "--yes",
        action="store_true",
        help="skip the confirmation prompt (for scripted use)",
    )
    args = parser.parse_args()

    login = args.login.strip()
    if not login:
        print("error: --login must not be empty.", file=sys.stderr)
        return 2

    password = _read_password(need_confirmation=not args.password_stdin)
    if not password:
        print("error: no password read.", file=sys.stderr)
        return 2
    minimum = sessions.password_min_length()
    if len(password) < minimum:
        print(
            f"error: the password is shorter than the configured minimum "
            f"({minimum} characters).",
            file=sys.stderr,
        )
        return 2

    conn = database.connect()
    try:
        row = conn.execute(
            "SELECT id FROM accounts WHERE login = ?", (login,)
        ).fetchone()
        if row is None:
            known = [r["login"] for r in conn.execute("SELECT login FROM accounts")]
            print(
                f"error: no account with login {login!r}. This database has: "
                f"{', '.join(known) or '(none)'}",
                file=sys.stderr,
            )
            return 2

        if not args.yes and sys.stdin.isatty():
            answer = input(f"Reset the password for {login!r}? [y/N] ").strip().lower()
            if answer not in {"y", "yes"}:
                print("aborted; nothing was changed.")
                return 1

        account_id = row["id"]
        with conn:
            conn.execute(
                "UPDATE accounts SET password_hash = ?, updated_at = ? WHERE id = ?",
                (sessions.hash_password(password), utcnow_z(), account_id),
            )
            # Mirror POST /auth/reset-password: a live session must not survive
            # the change, and a throttle earned while locked out must not
            # outlive the recovery.
            sessions_gone = conn.execute(
                "DELETE FROM sessions WHERE account_id = ?", (account_id,)
            ).rowcount
            throttles_gone = conn.execute(
                "DELETE FROM login_failures WHERE login = ?", (login,)
            ).rowcount
    finally:
        conn.close()

    # Never echo the password, and never its hash.
    print(
        f"Reset the password for {login!r} ({account_id}).\n"
        f"  sessions invalidated : {sessions_gone}\n"
        f"  throttle rows cleared: {throttles_gone}\n"
        "Sign in with the new password; every other session of that account was "
        "closed."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())