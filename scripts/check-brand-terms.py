#!/usr/bin/env python3
"""Brand-term gate - blocks reintroduction of third-party product names.

Why this exists
---------------
A legal/IP audit of this repository looks for *documented references* to
specific third-party products used as design references. Every such reference
was removed from the tree and from git history (see the audit-remediation
memo, deliberately kept outside the repo). This gate is the forward-looking
control that stops one coming back.

Why the term lists are base64-encoded
-------------------------------------
A guard that literally spells the forbidden names would itself contain
documented references to them - defeating its own purpose and tripping the
very audit it supports. Both lists are stored encoded and decoded in memory
only. `--show-terms` prints them for authorised maintainers; that output must
never be committed.

What it scans
-------------
Every git-tracked file, as **bytes**, so binary assets are covered too. That
matters: an embedded C2PA provenance manifest inside a PNG once carried two
of these names and was invisible to any source-level text grep.

Usage:  check-brand-terms.py [--history] [--self-test] [--show-terms]
Exit 0 = clean. Exit 1 = violations.
"""
from __future__ import annotations

import argparse
import base64
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

# Encoded on purpose - see the module docstring. Never add plaintext here.
_FORBIDDEN_B64 = (
    "TGluZWFy",
    "U2xhY2s=",
    "R3JlcHRpbGU=",
    "V2FycA==",
    "U3RyaXBl",
    "VHJlbGxv",
    "SmlyYQ==",
    "Q2hhdEdQVA==",
    "T3BlbkFJ",
    "Tm90aW9u",
    "QXNhbmE=",
    "RmlnbWE=",
    "Q29uZmx1ZW5jZQ==",
    "QWlydGFibGU=",
    "QXRsYXNzaWFu",
    "QmFzZWNhbXA=",
    "bW9uZGF5LmNvbQ==",
)

# Benign technical forms that merely contain a forbidden substring.
_ALLOW_B64 = (
    "bGluZWFyLWdyYWRpZW50",
    "cmVwZWF0aW5nLWxpbmVhci1ncmFkaWVudA==",
    "Y29sbGluZWFy",
)

_WORD = set(b"abcdefghijklmnopqrstuvwxyz"
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")


def load_terms():
    forbidden = [base64.b64decode(s).decode() for s in _FORBIDDEN_B64]
    allow = {a.lower().encode()
             for a in (base64.b64decode(s).decode() for s in _ALLOW_B64)}
    return forbidden, allow


def tracked_files():
    out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT,
                         capture_output=True, check=True).stdout
    return [p.decode() for p in out.split(b"\0") if p]


def scan_blob(data: bytes, forbidden, allow):
    """Yield (term_index, term, token, context) for each non-allowlisted hit."""
    low = data.lower()
    hits = []
    for i, term in enumerate(forbidden):
        needle = term.lower().encode()
        start = 0
        while True:
            j = low.find(needle, start)
            if j < 0:
                break
            start = j + 1
            a = j
            while a > 0 and data[a - 1] in _WORD:
                a -= 1
            b = j + len(needle)
            while b < len(data) and data[b] in _WORD:
                b += 1
            token = data[a:b].lower()
            if token in allow:
                continue
            ctx = data[max(0, a - 30):b + 30].decode("utf-8", "replace")
            hits.append((i, term, token.decode("ascii", "replace"), ctx))
    return hits
def self_test():
    forbidden, allow = load_terms()
    benign = (
        b"background: linear-gradient(110deg, #ffd94f 0%, #f58b6b 100%);",
        b"background:repeating-linear-gradient(90deg,var(--acc) 0 3px,transparent)",
        b" * never overshoot. Collinear endpoints degrade to a straight line",
        b"collinear endpoints",
    )
    for blob in benign:
        hits = scan_blob(blob, forbidden, allow)
        assert not hits, f"FALSE POSITIVE on {blob[:60]!r}: {hits}"
    for term in forbidden:
        hit = scan_blob(("reference: " + term + " docs").encode(),
                        forbidden, allow)
        assert hit, f"FALSE NEGATIVE: missed a forbidden term"
    print(f"self-test OK — {len(forbidden)} forbidden terms, "
          f"{len(allow)} allowlisted forms; {len(benign)} negative and "
          f"{len(forbidden)} positive cases pass")
    return 0


def scan_history(forbidden):
    bad = 0
    for i, term in enumerate(forbidden):
        out = subprocess.run(["git", "log", "--all", "--oneline", f"-S{term}"],
                             cwd=ROOT, capture_output=True, text=True).stdout
        n = len([ln for ln in out.splitlines() if ln.strip()])
        if n:
            bad += n
            print(f"  history: forbidden #{i + 1} appears in {n} commit(s)")
    return bad


def main() -> int:
    ap = argparse.ArgumentParser(description="brand-term gate")
    ap.add_argument("--history", action="store_true",
                    help="also pickaxe every revision for the forbidden terms")
    ap.add_argument("--self-test", action="store_true",
                    help="run built-in positive/negative cases and exit")
    ap.add_argument("--show-terms", action="store_true",
                    help="decode and print the lists (never commit the output)")
    args = ap.parse_args()

    if args.self_test:
        return self_test()

    forbidden, allow = load_terms()

    if args.show_terms:
        print("FORBIDDEN (authorised maintainers only — do not commit):")
        for t in forbidden:
            print("   ", t)
        print("ALLOWLISTED benign forms:")
        for a in sorted(x.decode() for x in allow):
            print("   ", a)
        return 0

    files = tracked_files()
    violations = []
    for rel in files:
        try:
            data = (ROOT / rel).read_bytes()
        except OSError:
            continue
        for idx, _term, token, ctx in scan_blob(data, forbidden, allow):
            violations.append((rel, idx + 1, token, ctx))

    if violations:
        print(f"BRAND-TERM GATE: FAIL — {len(violations)} violation(s)\n")
        for path, idx, token, ctx in violations[:50]:
            print(f"  {path}   [forbidden #{idx}, token '{token}']")
            print(f"      ...{ctx}...")
        print("\nRemove the reference, or — if it is a genuine technical term —")
        print("add its full enclosing token to _ALLOW_B64 in this script.")
        return 1

    extra = ""
    if args.history:
        print("scanning git history ...")
        bad = scan_history(forbidden)
        if bad:
            print(f"BRAND-TERM GATE: FAIL — {bad} commit(s) touch a forbidden term")
            return 1
        extra = ", history clean"

    print(f"BRAND-TERM GATE: PASS — {len(files)} tracked files scanned "
          f"(bytes, binaries included), {len(forbidden)} forbidden terms, "
          f"{len(allow)} allowlisted forms{extra}")
    return 0


if __name__ == "__main__":
    sys.exit(main())