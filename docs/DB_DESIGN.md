# BeanBoss - Database & API Design

**Root: `docs/ARCHITECTURE.md`.** Status: **implemented.** The browser performs every CRUD operation over a local **FastAPI** REST service; the service persists the workspace to **SQLite** and enforces the business rules. The machine-readable API contract is served by the running service at `/openapi.json` (interactive UI at `/docs`) - that spec, not this file, is the live authority.

The service is **behind a sign-in gate** with two per-workspace roles (**Manager** / **Developer**) and an enforced server-side ACL. The auth and tenancy design - accounts, sessions, the password-reset OTP, the role matrix, the audit log - is specified in **`docs/auth/DESIGN.md`** (§4 the endpoints, §5 the ACL matrix, §6 the tenancy mechanics, §8 - §9 the security posture) and **`docs/auth/AUDIT.md`** (the audit log). This document covers the database, the routes, and the business rules; where a rule is auth-specific it links instead of repeating.

## 1. Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser (Next.js)"]
        UI["Dashboard UI<br/>(React, Tailwind)"]
        API_CLIENT["src/lib/api.ts<br/>REST client"]
        STORE["src/lib/store.ts<br/>in-memory snapshot<br/>(useSyncExternalStore)"]
    end
    subgraph Service["FastAPI service (backend/, port 8100)"]
        AUTHZ["authz.py<br/>session dependency<br/>+ the ACL matrix"]
        ROUTERS["routers/*<br/>one router per resource"]
        MODELS["schema/models.py<br/>Pydantic wire models"]
        DATABASE["database.py<br/>transactional writes"]
        AUDIT["audit.py<br/>append-only log"]
    end
    DB[("SQLite file<br/>data/beanboss.db<br/>DDL: src/lib/persistence/schema.sql")]

    UI -->|"fetch / render"| STORE
    STORE -->|"calls"| API_CLIENT
    API_CLIENT -->|"JSON (wire format)<br/>credentials: include"| AUTHZ
    AUTHZ -->|"role check"| ROUTERS
    API_CLIENT --> ROUTERS
    ROUTERS -->|"validates"| MODELS
    ROUTERS -->|"executes"| DATABASE
    ROUTERS -->|"records"| AUDIT
    DATABASE --> DB
    AUDIT --> DB
```

**Division of responsibility**

| Layer | Owns |
|---|---|
| Browser | Rendering, local UI state (theme, selected project), the in-memory snapshot, and the session bootstrap. No workspace data is kept in `localStorage`. |
| Service | The database file, validation (wire contract), authentication and the ACL, and every business rule: activity feed, derived progress, dependency DAG, required project/story links, delete semantics, auditing. |
| SQLite | Durable storage; constraints (`NOT NULL`, `CHECK`, FKs, the no-cycle trigger) as the last line of defense. |

Run it: `npm run dev:api` (API on **8100**, bound to `127.0.0.1` - loopback only) + `npm run dev` (app on **3030**). The browser defaults to the host serving the page on `:8100`; override with `NEXT_PUBLIC_API_BASE_URL` (database path: `BEANBOSS_DB`). Because the service binds loopback only, the API is reachable from this machine alone; to expose it elsewhere, change `server.host` in `backend/config.yaml` deliberately. CORS is an **explicit origin allowlist** (`server.cors.allow_origins`, credentials on) rather than a wildcard, and mutations from an origin outside the allowlist are rejected with 403 by the Origin guard in `api.py`; the cookie is HttpOnly + SameSite=Lax + `Path=/` and the API is JSON-only, which is the documented posture (`docs/auth/DESIGN.md` §8 - §9). The browser bootstrap retries automatically while the service is down, so the app may start first.

**Authentication is fail-closed app-wide.** `backend/authz.py` installs a session dependency over the whole app behind an explicit allowlist: the only open paths are `/api/v1/health`, `/api/v1/health/ready`, `/auth/login`, `/auth/forgot-password` and `/auth/reset-password`. **A new router is protected by default.** `/auth/me` and `/auth/logout` are authenticated but do not require a workspace membership.

## 2. What happens when you save a task

Every write follows the same shape: authenticate → authorize → validate → one transaction → audit → re-fetch. The browser never computes activity events or progress itself.

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as FastAPI
    participant S as SQLite

    B->>A: PATCH /api/v1/tasks/{id} (full entity, wire format)
    A->>A: require_session (401) + ACL check (403)
    A->>A: validate against wire models (422 if invalid)
    A->>S: BEGIN
    A->>S: upsert task
    A->>S: append activity event ("Task … moved to …")
    A->>S: recompute project + story progress
    A->>A: check dependency DAG / blocked-Done (409 if violated)
    A->>S: append audit event (field-level)
    A->>S: COMMIT
    A-->>B: 200 updated task
    B->>A: GET /api/v1/workspace
    A-->>B: 200 full snapshot (client re-applies)
```

The audit write is part of the same transaction as the change it describes (append-only, field-level, uncapped - `docs/auth/AUDIT.md`).

## 3. HTTP API

Base path: `/api/v1`. Bodies use the **wire format** (snake_case - see `docs/DATA_MODEL_DESIGN.md`). Single-entity endpoints take/return the entity object; collection `GET`s return arrays. **Every route below requires a session** except the five allowlisted open paths (§1); the ACL column names the role each operation needs - `M` = Manager, `D` = any signed-in member, and "own" where the rule is about the caller's own assigned entity.

The full machine-readable contract is `/openapi.json`; the tables here are the narrative version and must not drift from it.

### 3.1 Auth, accounts and workspaces

| Method | Path | Purpose | ACL | Result |
|---|---|---|---|---|
| `POST` | `/auth/bootstrap` | **First run only.** Create the first account, make it the workspace Manager (`workspaces.assignee_member_id`), and sign in as it. Refuses with `409` once any account exists, so it cannot mint a second owner | open | `200` / `409 bootstrap_unavailable` / `422 password_too_short` |
| `GET` | `/auth/bootstrap` | Whether a first-run account can still be created - `true` exactly once on a fresh install. The login screen probes this so it never offers a sign-in form on a database with no accounts | open | `200` |
| `POST` | `/auth/login` | Sign in with email + password; sets the HttpOnly session cookie. Throttled per (login, IP) | open | `200` / `401` / `429 login_throttled` |
| `POST` | `/auth/forgot-password` | Issue a 6-digit reset OTP - **delivered to the service log**, never to a mail provider (D2). Always `200`, whether or not the account exists (no user enumeration) | open | `200` |
| `POST` | `/auth/reset-password` | Redeem the OTP and set a new password; invalidates every existing session of that account | open | `200` / `422` |
| `GET` | `/auth/me` | The signed-in identity: account, display name, memberships, the active workspace, and whether the caller is the workspace assignee | session | `200` / `401` |
| `POST` | `/auth/logout` | Destroy the session and clear the cookie | session | `204` |
| `GET` | `/accounts` | List login accounts (Manager-only) - the directory the People view links members to | M | `200` |
| `GET` | `/workspaces` | The caller's workspace memberships | session | `200` |
| `POST` | `/workspaces/{id}/activate` | Switch the session's active workspace (membership required) | session | `200` / `403 no_workspace_membership` |
| `PATCH` | `/workspaces/{id}` | Update the workspace block - currently only `assignee_member_id`, and only a Manager may set it; the assignee must be a **manager-role** member of this workspace | M | `200` / `422 unknown_reference` |

Sessions are **7-day sliding** (`auth.session_ttl_hours: 168`, refreshed at most hourly per session); ids are 256-bit random and only their SHA-256 is stored. Reset OTPs are 6-digit, hashed at rest, single-use, 10-minute TTL, and die after 5 wrong attempts. Login throttling is 5 failures per 15-minute window per (login, IP), counted in memory.

### 3.2 Workspace document

| Method | Path | Purpose | Result |
|---|---|---|---|
| `GET` | `/workspace` | The whole workspace as one wire document (an empty document is a valid state) - what the browser re-fetches after every mutation and on every `workspace_changed` event | `200` |

There is deliberately no import/export/reset surface on this route: the database is the source of truth, it is created and populated by alembic migrations (§7), and every change flows through the per-resource endpoints.

### 3.3 Tasks

| Method | Path | Purpose | ACL | Result |
|---|---|---|---|---|
| `GET` | `/tasks` | List; filters `?project_id=`, `?assignee_id=`, `?story_id=`, `?status=`, `?search=` | D | `200` |
| `POST` | `/tasks` | Create. An **Unassigned** task (null `assignee_id`) may only be created by a Manager | M / D | `201` |
| `GET` | `/tasks/{id}` | Fetch one | D | `200` |
| `PATCH` | `/tasks/{id}` | Update (full object; may change status, assignee, project, story, parent, labels, dependencies). A Developer may edit **only their own assigned** tasks | M / own | `200` / `403` |
| `DELETE` | `/tasks/{id}` | Delete - Manager-only. Dependency edges CASCADE, sub-tasks orphan to the top level, comments cascade | M | `204` |
| `POST` | `/tasks/{id}/comments` | Add a comment; the author is **the signed-in member**, never a client-supplied id | D | `201` |

### 3.4 Discussion (comments and reactions)

| Method | Path | Purpose | ACL | Result |
|---|---|---|---|---|
| `GET` | `/comments` | List comments (optionally by task) | D | `200` |
| `PATCH` | `/comments/{id}` | Edit a comment - its author, or a Manager | author / M | `200` / `403` |
| `DELETE` | `/comments/{id}` | Delete a comment - its author, or a Manager; its reactions cascade | author / M | `204` |
| `POST` | `/comments/{id}/reactions` | Add or toggle a reaction by the signed-in member; at most one per (comment, author, emoji) | D | `201` / `422 unknown_emoji` |
| `DELETE` | `/comments/{id}/reactions/{reaction_id}` | Remove the caller's own reaction | D | `204` |

### 3.5 Reference resources

Projects, stories, teams, members and labels share one shape - e.g. `projects`:

| Method | Path | Result |
|---|---|---|
| `GET` | `/{resource}` | List; `200` |
| `POST` | `/{resource}` | `201` |
| `GET` | `/{resource}/{id}` | `200` |
| `PATCH` | `/{resource}/{id}` | `200` |
| `DELETE` | `/{resource}/{id}` | `204` |

with `resource` ∈ {`projects`, `stories`, `teams`, `members`, `labels`}. Every mutation on these is **Manager-only** (the ACL matrix, `docs/auth/DESIGN.md` §6). Three deliberate asymmetries:

- **`labels` has no `PATCH`** - a label is never updated; it is created on the fly and deleted, which cascades its task links. A duplicate name is `409 duplicate_name` (compared case-insensitively).
- **`members` has one extra route**: `PATCH /members/{id}/role` (Manager-only). It refuses a **self-change**, and refuses to **demote the workspace assignee** until the responsibility is reassigned - both `403 permission_denied`, so the last Manager can never lock themselves out of their own workspace.
- **`GET /members` takes no query parameters**: the People view renders the whole directory, grouped by team with a trailing **"No team"** group, because a member with no team is valid (D6).

### 3.6 Activities

| Method | Path | Purpose | Result |
|---|---|---|---|
| `GET` | `/activities` | Newest-first feed; `?limit=` (capped at the configured `activity.max_events`, default **50**) | `200` |

### 3.7 Events (real-time)

| Method | Path | Purpose | Result |
|---|---|---|---|
| `GET` | `/events` | Open-ended `text/event-stream` (SSE). After each successful mutation the service sends one `workspace_changed` event to every subscriber; idle connections get a keepalive comment every 15s. Clients react by re-fetching `GET /workspace` - a burst of changes collapses into idempotent full resyncs, so no client can drift, and a (re)connecting client resyncs on open | `200` / `401` |

The fan-out is in `backend/realtime.py` (one queue per connection, `unsubscribe` in the stream's `finally`); the broadcast itself is middleware on the app (`backend/api.py`) - POST/PATCH/DELETE under `/api/v1/` that answered < 400, never reads or failed writes.

### 3.8 Backups

| Method | Path | Purpose | ACL | Result |
|---|---|---|---|---|
| `GET` | `/backups` | List snapshots (newest first): `name`, `size_bytes`, `created_at` | M | `200` |
| `POST` | `/backups` | Create a `VACUUM INTO` snapshot of the live database (consistent, point-in-time); prunes to the retention count | M | `201` |
| `DELETE` | `/backups/{name}` | Delete a snapshot | M | `204` |
| `POST` | `/backups/{name}/restore` | **Verify-then-restore**: the snapshot is opened and checked (row counts per table) before the live database is replaced; a snapshot that fails verification is rejected and the database is left unchanged. The pre-restore state is kept as `<db>.pre-restore` | M | `200` (row counts) / `409 backup_unreadable` / `404` |

`{name}` must match the snapshot naming rule (a single path segment - the regex is the path-traversal boundary). Snapshots live in the configured backup directory (`backup.dir`, default `data/backups`); the service also takes one automatically on a fixed interval (`backup.interval_minutes`, default 60) and keeps the most recent `backup.retention` (default 10).

### 3.9 Meta

| Method | Path | Purpose | Result |
|---|---|---|---|
| `GET` | `/health` | Liveness - the process answers (no database access) | `200` |
| `GET` | `/health/ready` | Readiness - the database file exists and its migrations are at head; `reasons` list when not | `200` / `503 not_ready` |

### 3.10 Status codes and error codes

Every error body carries a stable machine-readable `code` alongside the human-readable `detail`; the same code appears in the request log line (§3.11), so a failure is identifiable in the logs by method, path, status, and code in a single line.

| Status | Meaning | Error `code` |
|---|---|---|
| `201` / `204` | Created / write complete (no body) | - |
| `401` | No valid session (or it expired) | `authentication_required` |
| `403` | Authenticated but not allowed: the ACL matrix, no membership in the target workspace, a self role-change, or demoting the workspace assignee | `permission_denied`, `no_workspace_membership` |
| `404` | Entity does not exist | `not_found` |
| `409` | Business-rule conflict | `task_blocked` (a prerequisite is open), `task_cycle`, `self_parent`, `duplicate_name`, `member_referenced`, `project_referenced`, `story_referenced`, `backup_unreadable` |
| `422` | Invalid wire payload (Pydantic validation), or an unknown / off-allowlist reference | `invalid_payload`, `unknown_reference`, `unknown_member`, `unknown_author`, `unknown_emoji`, `mismatch` |
| `429` | Login throttled (5 failures per 15-minute window per login + IP) | `login_throttled` |
| `500` | Unhandled error (logged as `unhandled_error`) | `internal_error` |
| `503` | Readiness check failed | `not_ready` |

### 3.11 Observability

The service logs **one JSON object per line** on stdout (`backend/observability.py`):

- **Request lines** - one per request: `{"ts", "level", "event": "request", "method", "path", "status", "duration_ms"}`, plus `"code"` when the status is 4xx/5xx. Failures log at `WARNING`.
- **Lifecycle lines** - `service_started` (db path + applied revision) and `unhandled_error` (method, path, error type) at startup and on 500s.

Only whitelisted fields are ever emitted - **no request bodies, no passwords, no session ids, no OTP codes**. Uvicorn's own access/error lines remain on the same stream for human reading. The reset OTP is the one deliberate exception: it is logged because there is no mail transport (D2), and only by the auth router.

## 4. Where each rule is enforced

| Rule | Enforced by |
|---|---|
| A valid session is required | `authz.require_session`, installed app-wide behind a fail-closed allowlist → `401` |
| The caller may perform this operation | the ACL matrix in `backend/authz.py` → `403` |
| The caller belongs to the target workspace | `workspace_id` scoping on every tenant table → `403 no_workspace_membership` |
| Wire contract (enums, id patterns, lengths, required fields) | Pydantic models in `schema/models.py` → `422` |
| A task belongs to exactly one project and one story | `NOT NULL` + FK **RESTRICT** → `409 project_referenced` / `story_referenced` on delete |
| A task may be Unassigned | `assignee_id` is **nullable**, ON DELETE **SET NULL** - deleting a member unassigns their tasks and never blocks |
| Dependency graph stays acyclic | DDL self-dependency `CHECK` + no-cycle trigger, plus a router pre-check → `409 task_cycle` |
| A sub-task cannot be its own ancestor | router check → `422 self_parent`, plus the DDL parent `CHECK` |
| A task cannot be Done while a prerequisite is open | router check before `status="done"` → `409 task_blocked` |
| Activity events on every mutation | `backend/events.py`, appended in the same transaction |
| Derived project/story progress | `backend/progress.py`, after every task/project/story write |
| Activity feed capped at N events | trim on every append (`activity.max_events`, default 50) |
| Every write is audited, field-level, append-only | `backend/audit.py`, same transaction (`docs/auth/AUDIT.md`) |
| A role cannot be changed by its holder, and the workspace assignee cannot be demoted | the members router → `403 permission_denied` |

## 5. Relational model

Column names are `snake_case` to match the wire keys. The DDL in `src/lib/persistence/schema.sql` mirrors the applied alembic migrations and is the readable statement of the schema; this diagram summarizes it.

```mermaid
erDiagram
    WORKSPACES {
        string id PK
        string name
        string assignee_member_id FK "nullable; manager-role member only"
    }
    ACCOUNTS {
        string id PK
        string email UK
        string password_hash
        string display_name
        string active_workspace_id FK
    }
    TEAMS {
        string id PK
        string workspace_id FK
        string name
        string description
    }
    MEMBERS {
        string id PK
        string workspace_id FK
        string name
        float capacity_hours_per_day
        string role "enum: manager, developer"
        string account_id FK "nullable; UNIQUE"
    }
    MEMBER_TEAMS {
        string member_id PK
        string team_id PK
    }
    PROJECTS {
        string id PK
        string workspace_id FK
        string name
        string status "enum: planning, active, on_hold, completed"
        int progress
    }
    STORIES {
        string id PK
        string workspace_id FK
        string name
        int progress
    }
    LABELS {
        string id PK
        string workspace_id FK
        string name "UNIQUE case-insensitive"
        string color
    }
    TASKS {
        string id PK
        string workspace_id FK
        string title
        string description
        string assignee_id FK "nullable; ON DELETE SET NULL"
        string project_id FK "required; RESTRICT"
        string story_id FK "required; RESTRICT"
        string parent_id FK "nullable sub-task tree"
        string status
        string priority
        string due_date "CHECK YYYY-MM-DD"
        datetime status_changed_at
        float estimated_effort_hours
    }
    TASK_DEPENDENCIES {
        string task_id PK
        string depends_on_id PK "CHECK no self-loop; no-cycle trigger"
    }
    TASK_LABELS {
        string task_id PK
        string label_id PK
    }
    TASK_COMMENTS {
        string id PK
        string task_id FK "CASCADE"
        string author_id FK "nullable; SET NULL"
        string body
    }
    COMMENT_REACTIONS {
        string id PK
        string comment_id FK "CASCADE"
        string author_id FK "CASCADE"
        string emoji "UNIQUE per comment author emoji"
    }
    ACTIVITIES {
        string id PK
        string workspace_id "plain column; no FK by design"
        string type
        string message
        string entity_type "denormalized ref"
        string entity_id "denormalized ref"
        string entity_label "denormalized ref"
    }
    SESSIONS {
        string id PK "SHA-256 of the cookie value"
        string account_id FK "CASCADE"
        datetime expires_at
    }
    PASSWORD_RESET_OTPS {
        string id PK
        string account_id FK "CASCADE"
        string code_hash
        datetime expires_at
        int attempts
    }
    AUDIT_EVENTS {
        string id PK
        string actor_id FK "nullable; SET NULL"
        string workspace_id FK "nullable; SET NULL"
        string action
        string entity_type
        string entity_id
        json changes "field-level before and after"
    }

    WORKSPACES ||--o{ TEAMS : "CASCADE"
    WORKSPACES ||--o{ MEMBERS : "CASCADE"
    WORKSPACES ||--o{ PROJECTS : "CASCADE"
    WORKSPACES ||--o{ STORIES : "CASCADE"
    WORKSPACES ||--o{ LABELS : "CASCADE"
    WORKSPACES ||--o{ TASKS : "CASCADE"
    WORKSPACES |o--o| MEMBERS : "assignee_member_id"
    ACCOUNTS ||--o{ MEMBERS : "SET NULL"
    ACCOUNTS ||--o{ SESSIONS : "CASCADE"
    ACCOUNTS ||--o{ PASSWORD_RESET_OTPS : "CASCADE"
    MEMBERS ||--o{ MEMBER_TEAMS : "CASCADE"
    TEAMS ||--o{ MEMBER_TEAMS : "CASCADE"
    MEMBERS ||--o{ TASKS : "assignee SET NULL"
    PROJECTS ||--o{ TASKS : "RESTRICT"
    STORIES ||--o{ TASKS : "RESTRICT"
    TASKS ||--o{ TASKS : "parent_id SET NULL"
    TASKS ||--o{ TASK_DEPENDENCIES : "CASCADE"
    TASKS ||--o{ TASK_LABELS : "CASCADE"
    LABELS ||--o{ TASK_LABELS : "CASCADE"
    TASKS ||--o{ TASK_COMMENTS : "CASCADE"
    MEMBERS ||--o{ TASK_COMMENTS : "author SET NULL"
    TASK_COMMENTS ||--o{ COMMENT_REACTIONS : "CASCADE"
    MEMBERS ||--o{ COMMENT_REACTIONS : "author CASCADE"
```

Rules SQLite cannot express exactly - the id charset regex, the strict ISO-8601-UTC timestamp grammar, and the manager-role invariant of `workspaces.assignee_member_id` (a cross-table `CHECK`) - are enforced by the Pydantic layer and the routers on every write, so the wire contract is never weakened by the relational projection.

## 6. Delete semantics

The endpoints mirror the browser app exactly; the DDL is the safety net for non-API paths.

| Delete | Affected | Behavior | Rationale |
|---|---|---|---|
| **member** | `tasks.assignee_id` | **SET NULL** | the tasks survive, Unassigned - deleting a person never destroys their work |
| | `task_comments.author_id` | **SET NULL** | the comment survives, rendered "Former member" |
| | `comment_reactions` | **CASCADE** | a reaction without its author is meaningless |
| | `member_teams` | **CASCADE** | the junction rows go with the member |
| **project** | `tasks.project_id` | **RESTRICT** → `409 project_referenced` | every task belongs to exactly one project |
| **story** | `tasks.story_id` | **RESTRICT** → `409 story_referenced` | every task belongs to exactly one story |
| **team** | `member_teams` | **CASCADE** | memberships end; members survive |
| **label** | `task_labels` | **CASCADE** | the tag disappears from its tasks |
| **task** | sub-tasks, comments, dependencies, labels | sub-tasks **SET NULL** to top level; the rest **CASCADE** | a task's edges and discussion vanish with it |
| **comment** | `comment_reactions` | **CASCADE** | |
| **account** | `members.account_id` | **SET NULL** | the member survives as a directory entry that cannot sign in |
| **workspace** | every tenant table | **CASCADE** | tenancy |

`activities` has no FKs - its entity references are denormalized on purpose so the timeline stays meaningful after a delete. The wire contract only allows `*_deleted` events to reference a missing entity, so a delete also **purges the entity's older events** (created/updated/status) and keeps the `*_deleted` tombstone - otherwise the workspace document would carry a dangling reference and `GET /workspace` would fail validation.

`audit_events` is never purged or cascaded away: `actor_id` and `workspace_id` are SET NULL, so the trail survives the identity and the tenant it described.

## 7. Migrations and initial data

There is no "seed data" concept in the app: the database is created and populated by **alembic** migrations, and the service applies them at startup (`backend/database.py: run_migrations()`, called from the FastAPI lifespan; idempotent via the `alembic_version` table). Thirteen revisions:

| Revision | What it records |
|---|---|
| `0001` | The relational schema - the DDL that `src/lib/persistence/schema.sql` mirrors |
| `0002` | The **initial workspace**: 1 team, 3 people, 1 project, 3 stories, 19 tasks (17 done), 5 dependency edges, 40 activity events - the permanent record of the board state as of the 2026-11-22 consolidation, when the history was folded into this single data revision |
| `0003` - `0008` | The feature migrations behind wire 1.1: realtime + backup task completion, labels, the sub-task tree (`parent_id`), `status_changed_at`, comments + reactions, the `task_commented` activity type |
| `0009` | `project_id` / `story_id` become **required** on tasks (the default `Backlog` project/story; legacy nulls backfilled) - wire 1.2 |
| `0010` | The rebrand to BeanBoss |
| `0011` | `estimated_effort_hours` on tasks and the person's `capacity_hours_per_day` (both backfilled to 8h) - wire 1.3 |
| `0012` | The **auth/tenancy schema**, additive: `workspaces`, `accounts`, `sessions`, `password_reset_otps`, `audit_events`, `member_teams`; `members` gains `role`, `account_id`, `workspace_id` |
| `0013` | The **E-R cutover** - schema only, no board re-baseline: `owners` → `members`, `owner-*` → `member-*` ids, `tasks.owner_id NOT NULL` → `assignee_id` nullable, `team_id` → the `member_teams` junction, `workspace_id` on every tenant table, `workspaces.assignee_member_id`, and the `member_*` activity vocabulary. Legacy people migrate as `developer` - a migration grants no privileges |

A pristine database plus `alembic upgrade head` reproduces the recorded initial state byte-for-byte (asserted by `backend/tests/test_api.py::test_migrations_restore_initial_data`).

**The repo pins only the initial state.** Board changes made at runtime through the REST API are plain DML against the local database - they are *not* recorded as migrations, and the live database is never hand-edited. The app's own activity feed is the change log, and the database file is the source of truth for the current state. A new data migration is appropriate only for a deliberate one-off re-baseline of the initial workspace. `make migrate` applies pending revisions on demand (the service does it automatically at startup anyway). **Never edit an applied migration.**

The live database therefore holds more than `0002` recorded - the roadmap work added tasks and stories at runtime. That is expected: the database file, not the migration history, is the current state.

- **Storage** - the path lives in `backend/config.yaml` (`database.path`, default `data/beanboss.db`, gitignored); the `BEANBOSS_DB` environment variable overrides it (tests, one-off runs, the e2e harnesses). WAL mode is on for safe concurrent reads.

## 8. Consistency and backup

- **Single local writer.** The service owns the DB; every write is one transaction (all-or-nothing, including the activity event, the progress recompute, and the audit row).
- **Backup / restore.** The DB file is the backup unit (`VACUUM INTO` for point-in-time copies); restore is verify-then-replace (§3.8), and the service re-runs its (no-op) migration check on startup.
- **Derivations live in the service.** Progress percentages and the activity feed are computed server-side in the same transaction as the mutation; the browser only renders server answers.
- **The audit log is append-only and uncapped** - it is not subject to the activity feed's cap (`docs/auth/AUDIT.md`).

## 9. Testing

| Suite | Command | Covers |
|---|---|---|
| API integration | `npm run test:api` (uv/pytest; 173 tests) | every CRUD endpoint + business rules + auth + ACL + audit + realtime + backups + observability: status codes per §3.10, cycle/self-parent/blocked-Done 409s, the RESTRICT guards, SET NULL, activity message parity + the feed cap, derived progress, migration data restore, 422 wire validation, `/health/ready`, the structured log line shape, stable error codes, SSE handshake/burst/keepalive/disconnect, backup create/list/delete/retention and the restore round-trip |
| DDL invariants | `python3 tests/test_sqlite_schema.py` (162 checks) | every FK, every CHECK, the acyclicity trigger, reaction uniqueness, every `ON DELETE` |
| Wire contract | `python3 -m schema.tests` (75 checks) + `node e2e/schema-crosscheck.js` | the shared Pydantic models and the browser parser agree on every fixture |
| Browser unit | `npx vitest run` (306 tests, 17 files) | pure-logic modules, incl. `auth-scope.test.ts` (the role matrix) and `store.test.ts` |
| Types / lint | `npx tsc --noEmit`, `npm run lint` | 0 errors |
| Full stack e2e | `node e2e/e2e.js` (50 checks) | the UI drives the real REST service end-to-end: persistence across reload, kanban, drag-and-drop, real-time cross-client updates, the technical-task gates, the structured log line for a failed request. Never mutates the seed; deletes every task it creates |
| Auth gate, per role | `node e2e/auth-gate-check.js` (58 checks) | the role matrix for Manager **and** Developer, the People directory, the assignee control, the scoped Dashboard, and the two measured column-alignment guards |
| Auth ACL | `node e2e/auth-acl-check.js` (13 checks) | the server-side enforcement the UI cannot prove: the 401/403 paths, the self-role-change and assignee-demotion refusals, password rotation invalidating sessions |
| Restart persistence | `node e2e/restart-check.js` | state survives a service restart |
| Hydration | `node e2e/hydration-check.js` | no React hydration warnings, both phases |
| Bootstrap | `node e2e/bootstrap-check.js` (7 checks) | the app recovers when the API starts after it |
| Mermaid diagrams | `node e2e/mermaid-check.mjs` | every mermaid block in `docs/*.md` parses |

The e2e harnesses need a running app **and** API, plus `BEANBOSS_PW` (the seeded password, which is deliberately recorded nowhere). Run them against a scratch database (`BEANBOSS_DB=…`) when the live one matters.

## 10. Where the story stands

Shipped and tested (§9): the durable SQLite service, the REST surface, real-time cross-client updates (SSE + client resync), scheduled backups with verify-then-restore, and - since the User Login epic - **authentication, per-workspace roles, tenancy, and the audit log**. Natural follow-ups, in no particular order:

1. **Delta sync** - the real-time channel is deliberately a full-resync signal (`workspace_changed` → `GET /workspace`); a payload-carrying event would cut the resync round trip at the cost of client-side merge logic.
2. **More roles / a finer ACL** - the matrix is two roles today; adding one means extending `backend/authz.py` and the `capabilities()` predicate in `src/lib/auth-scope.ts` together, with `auth-acl-check.js` proving the server side.
3. **Off-device backup** - the scheduled interval and retention live in `backend/config.yaml`; a second machine or a remote store is a deployment concern beyond the local service.
4. **A real mail transport** - the reset OTP is log-delivered (D2) because there is no SMTP provider; swapping that in is a transport change, not a design one.
