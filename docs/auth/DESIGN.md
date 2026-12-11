# DESIGN - backend

Companion docs: `README.md` (decisions D1 - D8 + flagged interpretations), `FRONTEND.md`, `AUDIT.md`, `TERMINOLOGY.md`. This document is the implementation contract for the backend half of epic E39.

## 1. Data model (target state)

New tables (migration 0012 - purely additive):

```sql
CREATE TABLE workspaces (
  id          TEXT PRIMARY KEY,            -- workspace-<slug>
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
  -- assignee_member_id is added by 0013 (its FK target `members` does not
  -- exist until the owners rename lands)
);

CREATE TABLE accounts (
  id            TEXT PRIMARY KEY,          -- account-<uuid>
  login         TEXT NOT NULL UNIQUE,      -- lowercase firstname.lastname
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,             -- argon2id
  email         TEXT,                      -- nullable (OTP is log-delivered, D2)
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE sessions (
  id                  TEXT PRIMARY KEY,    -- SHA-256 of the cookie value
  account_id          TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  active_workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  created_at          TEXT NOT NULL,
  expires_at          TEXT NOT NULL        -- 7-day sliding (config)
);

CREATE TABLE password_reset_otps (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,               -- OTP hashed at rest
  expires_at  TEXT NOT NULL,               -- 10 minutes (config)
  attempts    INTEGER NOT NULL DEFAULT 0, -- max 5 (config)
  consumed    INTEGER NOT NULL DEFAULT 0, -- single-use
  created_at  TEXT NOT NULL
);

CREATE TABLE audit_events (
  id           TEXT PRIMARY KEY,           -- audit-<uuid>
  actor_id     TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  action       TEXT NOT NULL,              -- catalogue in AUDIT.md
  entity_type  TEXT,
  entity_id    TEXT,
  changes      TEXT,                       -- JSON: field diffs / delete snapshot
  timestamp    TEXT NOT NULL               -- service clock, ISO-8601 Z
);
-- indexes: audit_events(timestamp), audit_events(entity_type, entity_id),
--          audit_events(actor_id, timestamp), sessions(expires_at),
--          password_reset_otps(account_id)
```

E-R changes (migration 0013 - renames in place, rows preserved):

```sql
-- members (rebuilt from owners): id (CHECK member-* prefix), name,
--   capacity_hours_per_day (unchanged), created_at, updated_at, PLUS:
--   workspace_id  TEXT NOT NULL REFERENCES workspaces(id)
--   role          TEXT NOT NULL CHECK (role IN ('manager','developer'))
--   account_id    TEXT UNIQUE REFERENCES accounts(id) ON DELETE SET NULL
--   (team_id is DROPPED - membership moves to the junction below, D6)

CREATE TABLE member_teams (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  team_id   TEXT NOT NULL REFERENCES teams(id)   ON DELETE CASCADE,
  PRIMARY KEY (member_id, team_id)
);

-- teams/projects/stories/labels/tasks/activities: + workspace_id NOT NULL
-- tasks:            owner_id NOT NULL  ->  assignee_id TEXT NULL REFERENCES members(id)  (D5)
-- workspaces:       + assignee_member_id TEXT NULL REFERENCES members(id) ON DELETE SET NULL
--                   (app-enforced invariant: must be a manager-role Member of the
--                    same workspace - SQLite cannot express cross-table CHECKs)
-- task_comments / comment_reactions: no new columns (scoped via the task FK);
--                   task_comments keeps author_id; comment_reactions.owner_id
--                   is RENAMED to author_id (the reaction's author - "owner"
--                   is fully deprecated) + values rewritten owner-* -> member-*
```

## 2. Migrations

Two new alembic revisions (applied migrations are never edited; additive-first order so every FK target exists before it is referenced):

**0012 - auth + tenancy schema (additive only).** Creates the five tables + indexes above; seeds the first workspace row `workspace-beanboss` ("BeanBoss"). No renames, no destructions. `database.wipe_all` (the test-fixture wipe) learns the new tables.

**0013 - E-R refinement (rename + scoping).** Steps, following the existing 0008/0009 table-rebuild pattern for dependent FKs:

1. `ALTER TABLE owners RENAME TO members`, then rebuild `members` for the new columns (`workspace_id` = the seeded workspace; `role`; nullable unique `account_id`; `member-*` id CHECK) with ids rewritten `owner-*` → `member-*`; **drop `team_id`**;
2. backfill `member_teams` from the old `team_id` values;
3. rebuild `tasks`: `owner_id NOT NULL` → `assignee_id NULL` (values rewritten), plus `workspace_id NOT NULL`;
4. rebuild `teams`, `projects`, `stories`, `labels`, `activities` with `workspace_id NOT NULL`; the `activities` rebuild also swaps the type/entity CHECK constraints to the `member_*` / `member` vocabulary and rewrites `type`, `entity_type`, `entity_id` values - prose `message`s stay untouched (history, flagged interpretation #7);
5. `task_comments.author_id` value rewrite (plain UPDATE - no rebuild needed); `comment_reactions`: `ALTER TABLE comment_reactions RENAME COLUMN owner_id TO author_id` + value rewrite (the reaction's author - the "owner" concept is fully deprecated, so the column follows; see TERMINOLOGY.md §2);
6. add `workspaces.assignee_member_id` (FK to members) - seeded in §10.

Compatibility notes:

- `src/lib/persistence/schema.sql` (the DDL mirror) and `tests/test_sqlite_schema.py` are updated to the v1.4 DDL within the same epic (E39.1/E39.3) - mirror discipline holds.
- Restoring a pre-0012 backup restores an old-schema file; the startup `run_migrations()` re-applies the chain (self-healing).
- Exported v1.0 - v1.3 workspace files remain importable via the parser's migration chain (§3) - the compatibility story for files users may already hold.

## 3. Wire contract v1.4

`SCHEMA_VERSION = "1.4"` (schema/models.py + src/lib/schema.ts). The workspace document becomes **per-workspace** (common SaaS export convention):

```json
{
  "schema_version": "1.4",
  "exported_at": "…",
  "workspace": {
    "id": "workspace-beanboss", "name": "BeanBoss",
    "assignee_member_id": "member-bean-boss",
    "created_at": "…", "updated_at": "…"
  },
  "teams": [ "…unchanged…" ],
  "members": [
    { "id": "member-maya-chen", "name": "Maya Chen",
      "team_ids": ["team-beanboss-core"],
      "capacity_hours_per_day": 8,
      "role": "developer",
      "account_id": "account-maya-chen",
      "created_at": "…", "updated_at": "…" }
  ],
  "projects": [], "stories": [], "labels": [],
  "tasks": [ "… assignee_id: \"member-…\" | null …" ],
  "task_comments": [], "comment_reactions": [],
  "activities": [ "… member_* types …" ]
}
```

Model changes (schema/models.py; `StrictModel` extra="forbid" - every v1.4 document carries every key explicitly):

- `Owner` → **`Member`**: id pattern `member-`; `team_ids: list[str]` (required key, may be empty; every entry validated against known teams → 422, the `depends_on` pattern); `role` enum `manager|developer`; `account_id: str | None`; capacity and timestamps unchanged.
- `Task.assignee_id: str | None` (member- pattern when present; dangling → reject).
- `ActivityType`: `owner_*` → `member_created / member_updated / member_deleted` (old values removed - history is migrated by 0013 and the parser chain).
- `EntityType`: `owner` → `member`.
- `WorkspaceDocument`: `owners` → `members`, plus a `workspace: Workspace` block.

Parser (src/lib/schema.ts) - a new `migrate13()` extends the existing chain (0.1 → … → 1.3 → **1.4**), so old exports keep loading:

1. synthesize the `workspace` block (deterministic legacy id `workspace-legacy`);
2. `owners` → `members`: `team_id` → `team_ids: [team_id]`, ids `owner-*` → `member-*`, add `role: "developer"` (the safe default for legacy people) + `account_id: null`;
3. `tasks.owner_id` → `assignee_id` (values rewritten); `task_comments.author_id` rewrite; `comment_reactions.owner_id` → `author_id` (values rewritten);
4. activity `type` / `entity_type` / `entity_id` rewrites;
5. bump the version, then run full v1.4 validation.

**Runtime atomicity (E39.2 → E39.3/E39.4):** the browser's runtime path is `api.ts` → raw JSON → `fromWire`, and requests through `toWire` - `parseWorkspace`/ `serializeWorkspace` are tooling-only (validation/export/crosscheck). E39.2 therefore lands the parser's v1.4 ACCEPT side (migration chain + v1.4 validation + serialization) with **zero runtime change**: `fromWire`/`toWire`/the domain types keep their v1.3 shape until the server cutover. E39.3 (server) and E39.4 (client runtime + domain + components) must then land as **one green state** - a v1.4 server breaks the v1.3 client runtime and vice versa - so the two tasks ship together (two commits, one working tree).

Fixtures & tooling: `valid_full.json` re-based to v1.4 via `e2e/make-fixtures.py` (Pydantic exporter - canonical by construction); the v1.0 - v1.3 fixtures stay as migration inputs; new v1.4 reject fixtures (dangling assignee, unknown `team_ids` entry, bad role enum, missing `workspace` block). `workspace.schema.json` regenerated; `schema-crosscheck.js` exercises the TS parser and the Python models over the full fixture set including the migration chain.

## 4. Auth flows

**Login** `POST /api/v1/auth/login {login, password}`
- Normalize the login (trim, lowercase); look up the account; verify with argon2id.
- Success → create a session (256-bit random id from `secrets`; store its SHA-256; `active_workspace_id` = the account's first membership - auto-selected; NULL when the account has no memberships), set the cookie, return the `/auth/me` payload; audit `account_login`.
- Failure → generic 401 `authentication_required` ("Invalid login or password."); audit `account_login_failed` (actor NULL; the attempted login rides in `changes`).
- Throttle: 5 failures per 15-minute window per (login, IP) → 429. Counters are **SQLite-backed** (migration 0015), so restarting the service cannot clear a throttle; the original in-memory version could be reset that way, and were per-process rather than shared.

**Session / cookie** - `beanboss_session=<raw id>; HttpOnly; SameSite=Lax; Path=/; Max-Age=7d` (no `Secure` - plain http, §9; `auth.cookie_secure` flips it on for HTTPS, no Domain). Sliding expiry: an authenticated request refreshes `expires_at` (throttled to at most one write per hour per session to avoid write amplification). Role resolution is **per request** (session → account → active workspace → Member.role), so logout, role changes, and password resets take effect immediately - the property D1 was chosen for.

**Logout** `POST /api/v1/auth/logout` - delete the session row, clear the cookie, audit `account_logout`.

**`GET /api/v1/auth/me`** - the frontend bootstrap: `{account: {id, login, display_name, email}, memberships: [{workspace_id, workspace_name, role, is_assignee, member_id}], active_workspace_id}`. snake_case like every other endpoint's wire contract (AGENTS.md) - the browser maps it to its domain model exactly the way it maps the workspace collections.

**Forgot password** `POST /api/v1/auth/forgot-password {login}`
- Always 200 (no account enumeration).
- When the account exists: invalidate its outstanding OTPs; issue a new one - 6 digits from `secrets`, TTL 10 min, max 5 attempts, single-use, stored as SHA-256; **delivery = one structured log line** (D2), via the observability logger: `{"event": "password_reset_otp", "login": …, "code": …, "expires_in_minutes": 10}`; audit `password_reset_requested`.
- Documented caveat: anyone who can read the service log can reset any password - acceptable under the local trust model, which is also why the code is hashed at rest, short-lived, and single-use.

**Reset** `POST /api/v1/auth/reset-password {login, code, new_password}`
- Verify the OTP (exists, unexpired, attempts < 5, unconsumed); failure → 403 `permission_denied` + audit `password_reset_failed` (`changes.reason` ∈ `no_code | already_used | expired | attempts_exhausted | bad_code`; a wrong code consumes one attempt).
- Success → set the new argon2id hash (policy: ≥ `password_min_length`, default 8; must differ from the current password - re-verified against the stored hash), consume the OTP, **invalidate every session of the account** (all workspaces), audit `password_reset_completed`.

**Activate workspace** `POST /api/v1/workspaces/{id}/activate` - sets the session's active workspace (membership required); audit `workspace_activated`.

## 5. Endpoint map

| Route | Auth | Notes |
|---|---|---|
| `GET /api/v1/health`, `/health/ready` | open | liveness (unchanged) |
| `POST /api/v1/auth/login` / `forgot-password` / `reset-password` | open | throttled where noted (§4) |
| `POST /api/v1/auth/logout`, `GET /api/v1/auth/me` | session | |
| `GET /api/v1/workspaces`, `POST /api/v1/workspaces/{id}/activate` | session | my memberships / switch |
| `PATCH /api/v1/workspaces/{id}` | Manager | `{assignee_member_id}` - invariant: a manager-role Member of that workspace (§6) |
| `GET /api/v1/accounts` | session | `{id, login, display_name, email}` only - never hashes |
| `GET /api/v1/workspace` | session | the **active workspace's** document |
| `GET /api/v1/activities`, `GET /api/v1/events` (SSE) | session | SSE authenticates by cookie (`withCredentials`); event payloads carry `workspace_id` |
| `/api/v1/members` (renamed from `/owners`) | GET: session · writes: Manager | includes `PATCH /members/{id}/role` (Manager; self-change refused) |
| `/api/v1/tasks` | §6 matrix | |
| `/api/v1/projects` `/stories` `/teams` `/labels` `/comments` | §6 matrix | |
| `/api/v1/backups/*` | Manager | admin surface (flagged #10) |

Everything under `/api/v1/` except health and the three open auth endpoints requires a valid session (401 `authentication_required`); authorization failures are 403 `permission_denied` - stable coded errors per the observability convention.

## 6. ACL matrix (server-enforced; the UI mirrors - FRONTEND.md §6)

Role resolution: session → account → **active workspace** → Member.role.

| Capability | Manager | Developer |
|---|---|---|
| Read everything in the active workspace (document, activities, SSE, all views) | ✓ | ✓ |
| Create task / sub-task (any assignee) | ✓ | ✓ |
| Edit task fields/status (incl. assignee changes, Unassigned) | any task | **only tasks assigned to them** (D3) |
| Delete task | ✓ | ✗ always |
| Post comments / toggle reactions / create labels | ✓ any | ✓ any |
| Assign labels (task field) / delete label | ✓ / ✓ | own tasks / ✗ (flagged) |
| Delete comment | ✓ any | only their own (flagged) |
| Create/edit/delete member, team, project, story | ✓ | ✗ always |
| Change member role | ✓ (self refused - flagged #9) | ✗ |
| Set/clear workspace assignee | ✓ (target must be a manager-role Member of the same workspace; demoting the current assignee is blocked until reassigned - flagged #8) | ✗ |
| Backups | ✓ | ✗ |

Unassigned tasks are Manager-editable only (no one "is" the assignee, so the own-tasks rule never matches them).

## 7. Multi-tenancy mechanics

- The auth dependency sets `request.state.account / member / workspace_id` (the session's active workspace); the broadcast middleware stamps `workspace_id` onto SSE events and clients skip events for other workspaces (FRONTEND.md §1).
- `GET /api/v1/workspace` and SSE-triggered resyncs serve the **active** workspace's document; switching is the activate endpoint (§4).
- A session with no active workspace (account without memberships): data endpoints answer 403 `no_workspace_membership`; the frontend shows a "no workspace access" state (flagged #6).
- One session = one active workspace; no simultaneous multi-workspace state (flagged #11).

## 8. Config & dependencies

`backend/config.yaml` (+ the DEFAULTS mirror + typed accessors in config.py):

```yaml
server:
  cors:
    allow_origins: [http://localhost:3030, http://127.0.0.1:3030]
    allow_credentials: true     # flipped - the service now carries session cookies
auth:
  session_ttl_hours: 168        # sliding
  otp_ttl_minutes: 10
  otp_max_attempts: 5
  login_max_failures: 5
  login_window_minutes: 15
  password_min_length: 8
  cookie_name: beanboss_session
```

New dependency: **argon2-cffi** (argon2id - the OWASP first choice). Nothing else: sessions/OTPs use stdlib `secrets` + `hashlib`; the cookie/CORS machinery is the existing Starlette stack.

## 9. Security

- Passwords: argon2id; never logged, never audited (only hash changes are).
- Session ids: 256-bit random, stored SHA-256 (a DB leak ≠ session hijack); cookie `HttpOnly; SameSite=Lax; Path=/`; **no `Secure`** (plain http - documented; `auth.cookie_secure` flips the flag on for an HTTPS deployment, where a bearer token over http would be equally exposed).
- CSRF: SameSite=Lax keeps the cookie off cross-site requests; the JSON-only API, the CORS origin allowlist and the Origin guard in `api.py` (403 on a mutating request whose `Origin` is not listed) add defense in depth. **Superseded 2026-12-11:** the previous posture was `allow_origin_regex: ".*"` with credentials, justified as safe *precisely because* Lax governs cookie attachment. That leaned on a single control - a wildcard origin echoed back on a credentialed response, which is exactly what a security review flags - so it is now an explicit `allow_origins` list.
- Enumeration: forgot-password always 200; the login error is generic.
- Throttles: login failures per (login, IP); OTP attempts server-enforced.
- The OTP is logged **by design** (D2) - local trust model; hashed at rest, short-lived, single-use.
- `/accounts` never exposes hashes; logins are quasi-public (firstname.lastname).
- `audit_events` is append-only from the app's perspective (no UPDATE/DELETE code path exists; optional trigger hardening - AUDIT.md §6).

## 10. Seed (migration 0013)

- Workspace `workspace-beanboss` ("BeanBoss") - the row is created in 0012; `assignee_member_id` is set here.
- The three existing people become workspace Members (role `developer`) with Accounts `maya.chen`, `robin.alvarez`, `sam.okafor` - argon2id hashes of one shared default password whose **value is recorded nowhere in the repo** (product-owner instruction; the plaintext is generated once in an ephemeral script and never committed).
- New Member "Bean Boss" (`member-bean-boss`, role `manager`, core team) + Account `bean.boss`; the workspace assignee = Bean Boss's Member (flagged #4).
- Audit seed events (accounts provisioned, roles assigned, assignee set); one feed event (`member_created` - "Member "Bean Boss" added", actor NULL = system).
- No force-password-change-on-first-login this iteration (not requested; noted as the recommended hardening follow-up).

## 11. Backend test plan

- `backend/tests/test_auth.py` (new): the login/logout/me cycle over a cookie jar; wrong password → generic 401; throttle → 429; forgot → reset with the OTP read from the log; reset invalidates all sessions; password policy; no enumeration.
- `backend/tests/test_acl.py` (new): every matrix row - Developer 403s (entity writes, task delete, others'-task edits, label delete, role change, backups); own-task edit passes; unassigned tasks Manager-only; workspace-assignee invariants (non-manager target refused; demotion blocked while assignee); self role-change refused.
- `backend/tests/test_tenancy.py` (new): workspace scoping of every tenant read; activate/switch; SSE event `workspace_id` filtering; the no-membership state.
- `backend/tests/test_audit.py` (new): every mutation writes an audit row (actor + workspace + diff content); deletes snapshot the full row; auth events present.
- Existing suites re-based: `/members`, `assignee_id`, `team_ids`, `member_*` messages; migration tests (0012 additive; 0013 preserves rows - counts, ids, and messages before/after).
- Harness/e2e impact: FRONTEND.md §11.

## 12. Implementation notes (E39.6 - what landed, and what it changed)

The enforcement landed as designed, with five notes for the doc sync (E39.8):

1. **Two authenticated tiers, not one.** §5's "session" tier splits: `/auth/me` and `/auth/logout` (`authz.SESSION_ONLY_PATHS`) resolve a session WITHOUT requiring a membership, so the browser can always learn *who* it is - including the "signed in, no workspace" state that §7 and FRONTEND.md §1 render. Every other `/api/v1/` route requires a Member row in the active workspace (403 `no_workspace_membership`).
2. **The dependency is app-wide and fail-closed.** `api.py` installs `authz.require_session` as an app-level dependency with a path allowlist (the health probes + the three open auth endpoints; FastAPI's own `/docs` and `/openapi.json` sit outside `/api/v1/` and stay open). A new router is therefore protected by default - forgetting a per-route dependency cannot open a hole. A router that needs the actor declares `principal: Principal = Depends(authz.require_session)`; FastAPI caches the dependency per request, so it resolves once.
3. **Two matrix rows were silent and got a rule.** Comment *edit* follows the comment-delete rule (Developer: own only), and *reaction removal* follows it too (their own, or any for a Manager) - reaction toggling stays open to both roles exactly as the matrix says. Both are flagged for ratification.
4. **The audit diff is stored-vs-stored**, not stored-vs-incoming (AUDIT.md §2 updated to match): service-stamped bookkeeping never reads as an actor change, and `status_changed_at` joins `updated_at` in `audit.DEFAULT_DIFF_IGNORE`.
5. **The write layer is still single-workspace.** `database.py` stamps `DEFAULT_WORKSPACE_ID` on every insert. The schema is multi-tenant ready (`workspace_id NOT NULL` + FKs on the seven tenant tables, `sessions.active_workspace_id`, the per-workspace document) and the ACL/audit layer carries the principal's workspace id - but threading a real workspace through the inserts is the tenancy task (§11's `test_tenancy.py`), not E39.6. Until then a second workspace cannot be written to.

Endpoints added: `GET /workspaces` (my memberships), `POST /workspaces/{id}/activate`, `PATCH /workspaces/{id}` (the assignee, with the same-workspace-manager invariant), `GET /accounts` (trimmed - never hashes), `PATCH /members/{id}/role` (Manager-only; self-change and assignee-demotion refused).

**Test rebase:** the pre-auth suite could not survive enforcement unchanged - `conftest.py` now signs the `client` fixture in as a Manager (plus `developer_client` and the shared-database `manager_and_developer`), the SSE harness attaches a real session cookie to its hand-built ASGI scope, and the two "empty database" assertions filter the fixture's own identity (plumbing, not workspace data). No assertion was weakened.