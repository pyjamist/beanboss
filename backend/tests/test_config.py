"""Configuration: backend/config.yaml is the single source of truth.

Covers the accessor layer in backend/config.py: the checked-in YAML values
flow through, the environment overrides win over the YAML (database.py
resolves through the same accessor), boolean overrides are coerced rather than
assigned as strings, relative paths resolve against the repository root, and
the serve entry point runs.
"""
from __future__ import annotations

import os
import subprocess
import sys

import pytest

from backend import config, database


def test_yaml_values_flow_through_accessors():
    # The checked-in backend/config.yaml is the default the service runs with.
    assert config.server_host() == "127.0.0.1"
    assert config.server_port() == 8100
    # An explicit origin allowlist, not a wildcard (security review P0): with
    # allow_credentials on, a wildcard would echo any origin on a credentialed
    # response.
    assert config.cors_allow_origins() == [
        "http://localhost:3030", "http://127.0.0.1:3030"]
    # The client sends credentials: 'include' on every fetch (FRONTEND.md §1),
    # which requires the credentials echo (backend/config.yaml rationale;
    # docs/auth/DESIGN.md §8-§9).
    assert config.cors_allow_credentials() is True
    # The User Login epic's auth section (docs/auth/DESIGN.md §8) - the
    # policies the auth router and its tests read through sessions.py.
    assert config.auth_session_ttl_hours() == 168
    assert config.auth_cookie_name() == "beanboss_session"
    assert config.auth_otp_ttl_minutes() == 10
    assert config.auth_otp_max_attempts() == 5
    assert config.auth_login_max_failures() == 5
    assert config.auth_login_window_minutes() == 15
    assert config.auth_password_min_length() == 8
    assert config.max_activity_events() == 50
    assert os.path.isabs(config.db_path())
    assert config.backup_interval_minutes() == 60
    assert config.backup_retention() == 10
    assert os.path.isabs(config.backup_dir())
    assert config.backup_dir().endswith(os.path.join("data", "backups"))
    # database.py sources both knobs through config.py.
    assert database.MAX_ACTIVITY_EVENTS == config.max_activity_events()


def test_relative_db_path_resolves_from_repo_root(tmp_path, monkeypatch):
    monkeypatch.delenv("BEANBOSS_DB", raising=False)
    path = config.db_path()
    assert os.path.isabs(path)
    assert path.endswith(os.path.join("data", "beanboss.db"))


def test_env_override_wins_over_yaml(tmp_path, monkeypatch):
    override = str(tmp_path / "override.db")
    monkeypatch.setenv("BEANBOSS_DB", override)
    assert config.db_path() == override
    assert database.db_path() == override  # the persistence layer follows


def test_env_override_is_per_call_not_cached(tmp_path, monkeypatch):
    first, second = str(tmp_path / "a.db"), str(tmp_path / "b.db")
    monkeypatch.setenv("BEANBOSS_DB", first)
    assert config.db_path() == first
    monkeypatch.setenv("BEANBOSS_DB", second)
    assert config.db_path() == second


def test_boolean_env_override_is_not_the_raw_string(monkeypatch):
    """The trap this closes: ``bool("false")`` is True.

    An untyped override would make ``BEANBOSS_COOKIE_SECURE=false`` switch the
    cookie's Secure flag ON - inverting a security control with the very
    variable meant to set it - and ``BEANBOSS_LOG_OTP_CODES=false`` would keep
    logging reset codes while the operator believed they had turned it off.
    """
    monkeypatch.delenv("BEANBOSS_COOKIE_SECURE", raising=False)
    monkeypatch.delenv("BEANBOSS_LOG_OTP_CODES", raising=False)
    # Both checked-in defaults are now the SAFE posture: no Secure flag over
    # plain http (it would break sign-in), and no reset code in the log.
    assert config.cookie_secure() is False
    assert config.auth_log_otp_codes() is False

    monkeypatch.setenv("BEANBOSS_COOKIE_SECURE", "false")
    monkeypatch.setenv("BEANBOSS_LOG_OTP_CODES", "false")
    assert config.cookie_secure() is False
    assert config.auth_log_otp_codes() is False

    monkeypatch.setenv("BEANBOSS_COOKIE_SECURE", "1")
    monkeypatch.setenv("BEANBOSS_LOG_OTP_CODES", "1")
    assert config.cookie_secure() is True
    assert config.auth_log_otp_codes() is True


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("1", True), ("true", True), ("TRUE", True), ("True", True),
        ("yes", True), ("on", True), (" yes ", True),
        ("0", False), ("false", False), ("no", False), ("off", False),
        # A typo must DISABLE, never silently enable.
        ("maybe", False), ("secure", False),
    ],
)
def test_boolean_override_truthy_spellings(monkeypatch, raw, expected):
    monkeypatch.setenv("BEANBOSS_COOKIE_SECURE", raw)
    assert config.cookie_secure() is expected


def test_string_override_is_still_a_string(monkeypatch):
    """Coercion is type-directed, not blanket: a string knob keeps its value."""
    monkeypatch.setenv("BEANBOSS_COOKIE_NAME", "ignored_not_a_knob")
    assert config.auth_cookie_name() == "beanboss_session"


def test_serve_entrypoint_runs():
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    result = subprocess.run(
        [sys.executable, "-m", "backend.serve", "--help"],
        capture_output=True, text=True, cwd=root,
    )
    assert result.returncode == 0
    assert "config.yaml" in result.stdout
