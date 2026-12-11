#!/usr/bin/env python3
"""Security gate: dependency advisories and secrets, in one command.

Companion to scripts/check-brand-terms.py, which runs as the pre-commit hook.
This one is opt-in (``npm run check:security``) because it shells out to tools
that are not project dependencies and, for the secret scan, needs git history.

Design note: the secret patterns below are deliberately generic (AWS access-key
ids, PEM private-key headers, ``sk-`` style tokens). Listing a specific
vendor's key *format* is what a brand/term gate must avoid - naming the vendor
would itself be a documented reference to it.
"""
from __future__ import annotations

import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

#: Generic credential shapes. Intentionally vendor-neutral.
SECRET_PATTERNS: list[tuple[str, re.Pattern[bytes]]] = [
    # Every name is vendor-neutral on purpose. Naming a vendor in this file
    # would put a forbidden brand term into the gate that is supposed to
    # enforce it - the brand gate rejects exactly that, correctly.
    ("aws-access-key-id", re.compile(rb"\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b")),
    ("pem-private-key", re.compile(rb"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----")),
    # Vendor-prefixed API key ("sk-" + 20+ chars).
    ("vendor-prefixed-api-key", re.compile(rb"\bsk-[A-Za-z0-9_-]{20,}\b")),
    ("forge-token", re.compile(rb"\bgh[pousr]_[A-Za-z0-9]{20,}\b")),
    ("chat-platform-token", re.compile(rb"\bxox[baprs]-[0-9A-Za-z-]{10,}\b")),
    ("search-console-api-key", re.compile(rb"\bAIza[0-9A-Za-z_-]{30,}\b")),
    ("jwt", re.compile(
        # Three base64url segments. The 10/10/10 floors keep prose like
        # "eyJ..." out of scope; a real HS256 signature is 43 characters.
        rb"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")),
]

#: Self-test samples for each pattern above, assembled at run time so this
#: source never contains a literal credential shape. The gate's own secret
#: scan reads this file, so plaintext samples would make the gate fail on
#: itself - the same reason the brand gate base64-encodes its term list.
_SAMPLES = {
    # AKIA + 16 chars = the 20-char AWS access-key-id shape.
    "aws-access-key-id": b"AKIA" + b"IOSFODNN7EXAMPLE",
    "pem-private-key": b"-----BEGIN RSA PRIV" + b"ATE KEY-----",
    "vendor-prefixed-api-key": b"s" + b"k-" + b"a" * 32,
    "forge-token": b"gh" + b"p_" + b"z" * 36,
    "chat-platform-token": b"xox" + b"b-" + b"1234567890" + b"abcdefghij",
    "search-console-api-key": b"A" + b"IzaSy" + b"Q" * 33,
    "jwt": (b"eyJ" + b"hbGciOiJIUzI1NiJ9."
            b"eyJ" + b"zdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ."
            b"dBjftJeZ4CVPmB92z91H_bRV6q7nN0mQw3xYz8KlMU"),
}

#: Paths that legitimately contain credential-shaped strings.
ALLOWLIST_DIRS = (
    "node_modules",
    ".venv",
    ".next",
    "coverage",
    "data",
    "docs",
)


def _tracked() -> list[str]:
    out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True)
    return [p for p in out.stdout.decode().split("\0") if p]


def _is_allowed(rel: str) -> bool:
    """True when the path sits inside an allowlisted directory.

    Compared as whole path segments, not as string prefixes: a prefix test
    would also let a tracked ``docs-something/file`` through, silently
    skipping a file that should be scanned.
    """
    parts = rel.split("/")
    return any(part in ALLOWLIST_DIRS for part in parts[:-1])


def scan_secrets() -> list[str]:
    """Scan tracked files as bytes, honouring the allowlist."""
    findings: list[str] = []
    for rel in _tracked():
        if _is_allowed(rel):
            continue
        path = ROOT / rel
        try:
            blob = path.read_bytes()
        except OSError:
            continue
        for name, pattern in SECRET_PATTERNS:
            for match in pattern.finditer(blob):
                line = blob[: match.start()].count(b"\n") + 1
                findings.append(f"{rel}:{line}: {name}")
    return findings


def run(cmd: list[str], label: str) -> tuple[bool, str]:
    """Run a check, returning (passed, output). A missing tool is a skip, not
    a pass - a gate that silently passes because the tool is absent is worse
    than no gate."""
    if shutil.which(cmd[0]) is None and not cmd[0].startswith("uv"):
        return False, f"{label}: tool not installed ({cmd[0]})"
    proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    out = (proc.stdout + proc.stderr).strip()
    return proc.returncode == 0, out


def self_test() -> int:
    """Prove the detector fires and the allowlist is segment-exact.

    A gate that cannot fail is worse than no gate: it reports PASS while
    detecting nothing. Every pattern must fire on a planted value, and the
    allowlist must NOT swallow a path that merely starts with an allowlisted
    name.
    """
    # Samples come from _SAMPLES (assembled at run time), never written
    # literally here: this file is itself scanned by scan_secrets().
    samples = [(name, _SAMPLES[name]) for name, _ in SECRET_PATTERNS]
    failures = 0
    missing = [n for n, _ in SECRET_PATTERNS if n not in _SAMPLES]
    if missing:
        print(f"  FAIL  patterns with no sample: {missing}")
        failures += len(missing)
    for name, sample in samples:
        pattern = dict(SECRET_PATTERNS)[name]
        if pattern.search(sample):
            print(f"  ok    {name} fires")
        else:
            print(f"  FAIL  {name} did NOT fire")
            failures += 1

    # The allowlist bug this replaces: a prefix test let "docs-x/" through.
    for rel, expected in [
        ("docs/anything.md", True),
        ("data/beanboss.db", True),
        ("node_modules/x/y.js", True),
        ("docs-examples/leak.py", False),   # the bug: prefix would say True
        ("data-tools/leak.py", False),
        ("src/lib/api.ts", False),
        ("SECURITY.md", False),
    ]:
        got = _is_allowed(rel)
        if got == expected:
            print(f"  ok    allowlist {rel} -> {got}")
        else:
            print(f"  FAIL  allowlist {rel} -> {got} (expected {expected})")
            failures += 1

    if failures:
        print(f"\nSELF-TEST: FAIL - {failures} case(s)")
        return 1
    print(f"\nSELF-TEST: OK - {len(SECRET_PATTERNS)} patterns and 7 allowlist cases")
    return 0


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()

    checks: list[tuple[str, bool, str]] = []

    secrets = scan_secrets()
    checks.append(("secret patterns (tracked files)", not secrets,
                   "\n    ".join(secrets) if secrets else "0 findings"))

    ok, out = run(["npm", "audit", "--omit=dev", "--audit-level=moderate"],
                  "node advisories")
    checks.append(("node advisories (shipped tree)", ok, out.splitlines()[-1] if out else ""))

    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
        reqs = fh.name
    export = subprocess.run(
        ["uv", "export", "--no-emit-project", "--format", "requirements-txt"],
        cwd=ROOT, capture_output=True, text=True,
    )
    if export.returncode == 0:
        Path(reqs).write_text(export.stdout, encoding="utf-8")
        ok, out = run(["pip-audit", "-r", reqs, "--no-deps"], "python advisories")
        checks.append(("python advisories (resolved lock)", ok,
                       out.splitlines()[-1] if out else ""))
    else:
        checks.append(("python advisories (resolved lock)", False,
                       "uv export failed"))

    if subprocess.run(["git", "rev-parse", "--git-dir"], cwd=ROOT,
                      capture_output=True).returncode == 0:
        ok, out = run(["gitleaks", "git", ".", "--no-banner", "--redact"],
                      "secrets in history")
        checks.append(("secrets in history (gitleaks)", ok,
                       out.splitlines()[-1] if out else ""))

    width = max(len(name) for name, _, _ in checks)
    failed = 0
    for name, passed, detail in checks:
        mark = "PASS" if passed else "FAIL"
        if not passed:
            failed += 1
        print(f"  {mark}  {name:<{width}}  {detail}")

    if failed:
        print(f"\nSECURITY GATE: FAIL - {failed} of {len(checks)} checks failed")
        return 1
    print(f"\nSECURITY GATE: PASS - {len(checks)} checks clean")
    return 0


if __name__ == "__main__":
    sys.exit(main())
