"""Service configuration for the BeanBoss API.

Every runtime knob of the backend service lives in ``backend/config.yaml``;
this module is the single place that reads it. Other modules call the typed
accessors below - they never open the file or read environment variables
themselves.

Precedence (highest first):

1. environment variables - ``BEANBOSS_DB`` overrides ``database.path``
   (used by the test fixtures and one-off runs)
2. ``backend/config.yaml``
3. built-in defaults (mirror the YAML, so a missing key or a missing file
   degrades gracefully instead of crashing the service)

Relative paths resolve against the repository root.
"""
from __future__ import annotations

import copy
import os
from typing import Any

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_PATH = os.path.join(ROOT, "backend", "config.yaml")

#: Built-in defaults; mirror backend/config.yaml.
DEFAULTS: dict[str, Any] = {
    "server": {
        "host": "127.0.0.1",
        "port": 8100,
        "cors": {
            "allow_origins": ["http://localhost:3030", "http://127.0.0.1:3030"],
            "allow_credentials": True,
        },
    },
    "auth": {
        "session_ttl_hours": 168,
        "otp_ttl_minutes": 10,
        "otp_max_attempts": 5,
        "login_max_failures": 5,
        "login_window_minutes": 15,
        "password_min_length": 8,
        "cookie_name": "beanboss_session",
        "cookie_secure": False,
        "log_otp_codes": False,
    },
    "database": {"path": "data/beanboss.db"},
    "activity": {"max_events": 50},
    "backup": {"dir": "data/backups", "interval_minutes": 60, "retention": 10},
}

#: The environment knobs the service honors: env var -> dotted key.
#:
#: ``BEANBOSS_PORT`` exists so a harness can start an isolated instance beside a
#: developer's already-running service - the e2e security check does exactly
#: that, against a scratch database, so it neither kills the running service
#: nor writes to the real one.
#:
#: ``BEANBOSS_COOKIE_SECURE`` and ``BEANBOSS_LOG_OTP_CODES`` exist so a
#: deployment can take the hardened posture (security review P1) without
#: editing the checked-in YAML. Both default to the plain-http local setting,
#: which is correct on a developer machine and wrong behind TLS or anywhere the
#: log is shipped: a reset code in a collected log is a credential in it.
#:
#: There is deliberately NO ``BEANBOSS_HOST`` knob. The loopback bind is the
#: control under test, so an environment variable must not be able to widen it
#: back onto the LAN; the port is inert on its own.
_ENV_OVERRIDES: dict[str, str] = {
    "BEANBOSS_DB": "database.path",
    "BEANBOSS_PORT": "server.port",
    "BEANBOSS_COOKIE_SECURE": "auth.cookie_secure",
    "BEANBOSS_LOG_OTP_CODES": "auth.log_otp_codes",
}

#: The spellings that mean "yes" for a boolean knob.
_TRUTHY = frozenset({"1", "true", "yes", "on"})


def _coerce(raw: str, current: Any) -> Any:
    """Type an override to whatever value it is replacing.

    This matters for the security flags. Assigning the raw string to a boolean
    would make ``bool("false")`` True, so ``BEANBOSS_COOKIE_SECURE=false``
    would switch the cookie's Secure flag ON - inverting the control with the
    very variable meant to set it. Anything not in ``_TRUTHY`` reads as false,
    so a typo disables rather than silently enables.
    """
    if isinstance(current, bool):
        return raw.strip().lower() in _TRUTHY
    return raw

# The YAML is parsed once (lazily); environment overrides are applied on
# every load() call so per-test monkeypatching of BEANBOSS_DB / BEANBOSS_PORT
# works.
_FILE_DATA: dict[str, Any] | None = None


def _load_file() -> dict[str, Any]:
    global _FILE_DATA
    if _FILE_DATA is None:
        data: dict[str, Any] = {}
        try:
            with open(CONFIG_PATH, encoding="utf-8") as handle:
                loaded = yaml.safe_load(handle)
            if isinstance(loaded, dict):
                data = loaded
        except FileNotFoundError:
            pass  # built-in defaults keep the service runnable
        _FILE_DATA = data
    return _FILE_DATA


def _deep_merge(base: dict, extra: dict) -> dict:
    for key, value in extra.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            _deep_merge(base[key], value)
        else:
            base[key] = value
    return base


def load() -> dict[str, Any]:
    """The merged configuration: defaults <- config.yaml <- env overrides."""
    merged = copy.deepcopy(DEFAULTS)
    _deep_merge(merged, _load_file())
    for env_name, dotted in _ENV_OVERRIDES.items():
        value = os.environ.get(env_name)
        if not value:
            continue
        node = merged
        *parents, leaf = dotted.split(".")
        for key in parents:
            node = node[key]
        node[leaf] = _coerce(value, node.get(leaf))
    return merged


# ---------------------------------------------------------------------------
# Typed accessors (the only interface the rest of the service uses)
# ---------------------------------------------------------------------------

def server_host() -> str:
    """Interface the API binds (uvicorn --host)."""
    return str(load()["server"]["host"])


def server_port() -> int:
    """Port the API listens on (uvicorn --port; BEANBOSS_PORT overrides)."""
    return int(load()["server"]["port"])


def cors_allow_origins() -> list[str]:
    """Explicit origin allowlist (CORS middleware + the Origin guard in api.py).

    A list rather than a wildcard regex on purpose: with allow_credentials on,
    a wildcard echoes *any* origin - including a malicious page's - while the
    response carries the session cookie. See backend/config.yaml.
    """
    raw = load()["server"]["cors"]["allow_origins"]
    if isinstance(raw, str):
        raw = [raw]
    return [str(origin) for origin in raw]


def cors_allow_credentials() -> bool:
    """Whether CORS responses carry credentials (flipped for the User Login
    cutover - the client sends credentials: 'include'; see config.yaml)."""
    return bool(load()["server"]["cors"]["allow_credentials"])


def cookie_secure() -> bool:
    """Whether the session cookie carries the Secure flag.

    False for the default plain-http local deployment - a Secure cookie is
    never sent over http, so enabling it there would break sign-in outright.
    Set ``auth.cookie_secure: true`` when the app is served over HTTPS.
    """
    return bool(load()["auth"]["cookie_secure"])


def db_path() -> str:
    """Absolute path of the SQLite file (BEANBOSS_DB overrides the YAML)."""
    path = str(load()["database"]["path"])
    return path if os.path.isabs(path) else os.path.join(ROOT, path)


def max_activity_events() -> int:
    """The standing cap on stored activity events."""
    return int(load()["activity"]["max_events"])


def backup_dir() -> str:
    """Directory holding backup snapshots (absolute; created on demand)."""
    path = str(load()["backup"]["dir"])
    return path if os.path.isabs(path) else os.path.join(ROOT, path)


def backup_interval_minutes() -> int:
    """How often the background task takes a scheduled backup."""
    return int(load()["backup"]["interval_minutes"])


def backup_retention() -> int:
    """How many recent backups are kept (older ones are pruned)."""
    return int(load()["backup"]["retention"])


# --- auth (User Login epic; docs/auth/DESIGN.md §8) ---------------------------


def auth_session_ttl_hours() -> int:
    """Session lifetime in hours - sliding: an authenticated request refreshes
    it (throttled to one write per hour per session)."""
    return int(load()["auth"]["session_ttl_hours"])


def auth_cookie_name() -> str:
    """The session cookie's name (HttpOnly, SameSite=Lax, Path=/)."""
    return str(load()["auth"]["cookie_name"])


def auth_otp_ttl_minutes() -> int:
    """How long a password-reset code stays valid."""
    return int(load()["auth"]["otp_ttl_minutes"])


def auth_otp_max_attempts() -> int:
    """Wrong-code attempts allowed per reset code before it dies."""
    return int(load()["auth"]["otp_max_attempts"])


def auth_login_max_failures() -> int:
    """Failed sign-ins allowed per (login, IP) per window before a 429."""
    return int(load()["auth"]["login_max_failures"])


def auth_login_window_minutes() -> int:
    """The throttle window in minutes."""
    return int(load()["auth"]["login_window_minutes"])


def auth_password_min_length() -> int:
    """The reset-password policy floor."""
    return int(load()["auth"]["password_min_length"])


def auth_log_otp_codes() -> bool:
    """Whether to log OTP reset codes at INFO (docs/auth/DESIGN.md D2).

    OFF by default (security review, December 2026): a reset code in the
    service log is a credential in the log, and logs get shipped, retained and
    read by people who should never see one. A trusted local environment opts
    in explicitly - ``BEANBOSS_LOG_OTP_CODES=1``, or ``auth.log_otp_codes:
    true`` in the YAML - which is what the test suite and the forgot-password
    e2e harnesses do so they can still read the code from the structured log.

    With it off the reset still works end to end; the code is simply
    unrecoverable from the log, and a ``password_reset_otp_suppressed`` event
    records that one was withheld.
    """
    return bool(load()["auth"]["log_otp_codes"])
