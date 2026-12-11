# Security policy

## Reporting a vulnerability

**Please do not open a public issue.** Use GitHub's private vulnerability
reporting: **[Report a vulnerability](https://github.com/pyjamist/beanboss/security/advisories/new)**.
That opens a private advisory thread visible only to you and the maintainers.

If private reporting is not available to you, email the account owner instead
(the address on the commit authorship) and say that the message concerns a
security issue. Do not include a proof of concept, a credential, or a session
token in the first message - offer to share them once contact is established.

Please include:

- what you tried, and the version or commit you tried it against
- the impact you believe it has, in your words
- anything you think makes it exploitable in practice rather than only in theory

We will acknowledge within a few business days and keep you updated as we work
through it. Please give us a reasonable window to ship a fix before publishing.

## Scope and trust model

Read this before reporting, because much of what looks like a vulnerability is
a deliberate property of a local-first app:

- **BeanBoss runs on your machine, for you.** The API binds **loopback only**
  (`server.host: 127.0.0.1`) and CORS is limited to an explicit origin
  allowlist. There is no multi-tenant hosting, no public deployment, and no
  telemetry. A loopback bind does not stop a webpage in *your* browser from
  reaching `127.0.0.1:8100`, which is why the allowlist and the Origin guard in
  `api.py` (403 on a mutating request whose `Origin` is not listed) are both
  load-bearing. `e2e/bootstrap-check.js` asserts all of this.
- **A fresh install has no accounts at all.** Migration 0016 re-baselined the
  initial workspace to empty, and the first account you create through the
  app's "Create your workspace" screen becomes the Manager. That endpoint is
  one-shot: it answers `409` once any account exists.
- **Databases created before that re-baseline keep their accounts.** Migration
  0016 only empties a database that has never had a session, so an existing
  install is never wiped. Those installs still carry the accounts seeded by
  migration 0013, which share one default password whose value is deliberately
  recorded **nowhere in this repo** - only the argon2id hashes are embedded.
  There is no second signup path, so an operator locked out of such a database
  must reset through the forgot-password flow.
- **Login throttling is persistent.** 5 failures per (login, IP) per 15-minute
  window, then 429. The counters live in SQLite (migration 0015), so restarting
  the service cannot clear a throttle.
- **Password-reset codes are logged** at INFO by default (`auth.log_otp_codes`,
  decision D2 in `docs/auth/DESIGN.md`) so the flow is testable on a machine
  you control. Set the flag to `false` for anything that is not trusted-local;
  the code is then never written to the log, only a suppression event.
- **The session cookie is `HttpOnly; SameSite=Lax; Path=/`.** `Secure` is off by
  default because a `Secure` cookie is never sent over plain http, which would
  break sign-in on the default localhost deployment. Set
  `auth.cookie_secure: true` when - and only when - the app is served over HTTPS.
- **Hardened deployments are an environment change, not a file edit.** Both
  flags that default to the local posture can be flipped per deployment without
  forking `backend/config.yaml`:

  ```bash
  BEANBOSS_COOKIE_SECURE=1 BEANBOSS_LOG_OTP_CODES=0   # HTTPS + never log a code
  ```

  Boolean overrides are parsed, not assigned - `bool("false")` is `True`, so an
  untyped override would switch `Secure` ON by setting it to `false`. Only
  `1`/`true`/`yes`/`on` (any case) mean yes; anything else means no, so a typo
  disables rather than silently enables.
- **Locked out of a pre-existing database?** Migration 0013 seeded accounts
  sharing one default password whose value is recorded nowhere, and bootstrap is
  one-shot. `scripts/reset-owner-password.py` is the local-admin way back: it
  hashes through the app's own argon2id, invalidates that account's sessions and
  clears its throttle rows, and reads the new password from a prompt or stdin so
  it never reaches `argv` or shell history. It needs read-write access to the
  database file, which already grants full control of the data - so it escalates
  nothing. Prefer forgot-password whenever the reset code is reachable.
- **The database is the source of truth and is not encrypted at rest.** Anyone
  with read access to `data/beanboss.db` already has the data; that is a
  filesystem-permission question, not an application one.
- **`data/` is gitignored.** A report about data found in a push is about the
  repository configuration, not the app.

## What we will and will not treat as in scope

In scope: anything that lets an unauthenticated or cross-origin caller reach
data or state it should not, a session or credential that leaks outside the
process that owns it, an authorization bypass, or a dependency vulnerability
with a demonstrated path into this app.

Out of scope, and unlikely to be actionable: findings that require an attacker
to already have filesystem access to the machine or to `data/beanboss.db`;
denial of service against a local single-user service; missing HTTPS (there is
no TLS termination by design - put a reverse proxy in front if you need one);
and findings in dependencies that this app does not exercise.

## How this project checks itself

The controls below run against the repository and are the ones a reviewer
should expect to see pass. `docs/ARCHITECTURE.md` §Verification carries the
exact commands.

| Check | Command | What it proves |
|---|---|---|
| Brand/term gate | `npm run check:brand` | No forbidden terms in any tracked file, bytes included |
| Python advisories | `pip-audit -r <lock export> --no-deps` | No known vulnerability in the resolved dependency set |
| Node advisories | `npm audit --omit=dev` | No known vulnerability in the shipped tree |
| Secrets in history | `gitleaks git .` | No credential committed, in any revision |
| Wire contract | `python3 -m schema.tests` | The JSON contract the browser and service share is intact |
| DDL invariants | `python3 tests/test_sqlite_schema.py` | The relational schema enforces what the docs claim |
| E2E security check | `node e2e/bootstrap-check.js` | The deployed posture holds: loopback bind, LAN unreachable, CORS allowlist, Origin guard, first-run bootstrap |

The pre-commit hook runs the brand gate on every commit. Both workflows are
pinned to full commit SHAs and run with least-privilege `permissions`.
