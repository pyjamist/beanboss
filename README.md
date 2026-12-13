# BeanBoss

A task and project tracker that runs entirely on your own machine. No cloud, no account, no telemetry - your work lives in a single database file on your disk that you own and can back up.

It is aimed at developers and small teams who want a lightweight alternative to a hosted tracker: projects, stories, tasks, teams and people, a Kanban board, a timeline, a dependency graph and an activity log, with a Manager/Developer role split that the server enforces.

*Under the hood: a [Next.js](https://nextjs.org) (App Router) browser client in TypeScript, React 19 and Tailwind CSS 4, talking to a local **FastAPI** REST service that persists everything to **SQLite**. The browser is a pure REST client; the service owns storage, validation and the business rules (activity feed, derived progress, dependency DAG, authentication and the Manager/Developer role ACL).*

![BeanBoss in dark theme - a four-view sampler: Dashboard, Projects, Kanban and the dependency graph](docs/screenshots/readme-sampler.png)

<sub>(UI text is intentionally not legible)</sub>

## What it does

- **Keep track of work** - projects, stories, tasks, teams and people, each with a status (Todo, In Progress, Paused, Done), a priority, a due date and an optional owner.
- **Look at it your way** - a Dashboard summary, a filterable task list, a drag-and-drop Kanban board, a Timeline of due dates, and a dependency graph showing what is blocking what.
- **Respect blockers** - a task cannot be marked done until the tasks it depends on are, and circular dependencies are refused.
- **Stay private** - no cloud, no telemetry, no third party. Everything is stored in one SQLite file on your own disk.
- **Split responsibilities** - a Manager can do everything; a Developer can create and comment anywhere but edits only their own tasks. The server enforces this, not just the interface.
- **Remember what happened** - an activity feed of changes, plus a field-level audit log recording who changed what.

## Getting Started

### Prerequisites

- **Node.js 20.9+** - Next.js 16's floor; developed on 24
- **Python 3.11+** - `requires-python` in `pyproject.toml`; developed on 3.13
- **[uv](https://docs.astral.sh/uv/)** - creates and syncs the Python environment (`brew install uv`, or `curl -LsSf https://astral.sh/uv/install.sh | sh`)
- **npm** - ships with Node

### Install and run

Two processes: the **API** (FastAPI, port 8100) and the **web app** (Next.js, port 3030).

```bash
make dev      # one command - starts the API and the app together (Ctrl-C stops both)
```

On a fresh pull `make dev` installs what is missing first - `uv sync` for the Python environment and `npm install` when `node_modules` is absent - so no separate install step is needed. (`make setup` still syncs the Python environment up front if you prefer; the two-terminal variant below needs `npm install` once.)

Or, separately, in two terminals:

```bash
npm run dev:api   # terminal 1 - the API on http://localhost:8100
npm run dev       # terminal 2 - the app on http://localhost:3030
```

`make dev` waits for the API's health endpoint before starting the app, so the first page load talks to a live service instead of showing the waiting notice (the app would self-heal regardless). The other targets: `make api` / `make app` (single process), `make stop` (stop the listeners on ports 8100/3030), `make restart`, `make test` (API test suite), `make migrate` (apply pending alembic migrations), `make clean` (build artifacts only - never the database).

The app runs on port **3030** by default (pinned with `-p 3030` in the npm scripts). Every backend knob - bind host and port, CORS policy, database path, activity-feed cap - lives in `backend/config.yaml` (read exclusively through `backend/config.py`); the launch entry point (`backend/serve.py`, behind `make api`, `scripts/dev.sh`, and the npm `dev:api`/`start:api` scripts) takes its host/port from there, so no launcher hardcodes them. Override the browser's API base URL with `NEXT_PUBLIC_API_BASE_URL` and the database path with `BEANBOSS_DB`. The API serves its OpenAPI spec at `http://localhost:8100/openapi.json` and an interactive UI at `/docs`.

### First run

A fresh install starts **completely empty** - no projects, stories, tasks, teams, members or accounts. 

Open [http://localhost:3030](http://localhost:3030) and you will see **Create your workspace**:

> This install is empty. The first account you create becomes the Manager and signs you in.

Enter **Your name**, a **Login**, a password and its confirmation. That account becomes the workspace **Manager** - full CRUD, task deletion, role management, the workspace assignee - and you are signed straight in. It is one-shot: there is no signup for an existing workspace, and no other route can mint the first Manager, so once any account exists the service answers `409` and the screen reverts to ordinary sign-in.

The single `workspaces` row survives the emptying deliberately - every tenant table carries `workspace_id NOT NULL`, so that root row is what allows the first insert. Everything you create afterwards lives in `data/beanboss.db`, which is the backup unit.

### The database

The service's SQLite database (`beanboss.db`) is managed by **alembic migrations** (`backend/migrations/`): on startup the service applies the whole migration set - schema first, then the empty-workspace re-baseline. Migrations record only the schema and that initial state; board changes made through the app are plain database writes. If a database created under an older migration history fails to start, re-baseline it: `make stop`, delete `data/beanboss.db`, `make migrate`.

## Scripts

| Command            | Description                                       |
| ------------------ | ------------------------------------------------- |
| `make dev`         | Start the API (8100) and the web app (3030) together in one command (installs missing dependencies first) |
| `make stop`        | Stop whatever is listening on ports 8100 and 3030 |
| `npm run dev`      | Start the web app dev server on port 3030         |
| `npm run dev:api`  | Start the FastAPI service on port 8100, bound to loopback only (uvicorn)  |
| `npm run build`    | Create a production build                         |
| `npm start`        | Serve the production build on port 3030           |
| `npm run start:api`| Run the API with uvicorn (port 8100)              |
| `npm run test:api` | API test suite (pytest, `backend/tests/`)         |
| `npm run lint`     | Run ESLint (next/core-web-vitals + TypeScript)    |
| `npx tsc --noEmit` | Type-check without emitting                       |

## Feature reference

<details>
<summary>The complete, detailed feature list (technical)</summary>

- **Dashboard** - summary cards (projects, open tasks, completed, recent activity), an "Up next" list, and the recent-activity timeline. "Open Kanban" (in the Up next header) jumps to the Kanban board; "View all" expands the open-task list in place (scrollable) instead of navigating away.
- **Task tracker** - create, edit, and delete tasks (with confirmation), change status between Todo / In Progress / **Paused** / Done, filter by status, priority, **project, story, and assignee**, sort by **due date** (soonest or latest first), assign a task to a project, overdue and due-soon indicators, and useful empty states.
- **Task assignee** - a task may be assigned to a **member**, or left **Unassigned** (the assignee is optional since wire v1.4, D5 - "Unassigned" is a first-class state, not an error). Members are browsable in the **People** view.
- **Sign-in & roles** - the app is behind a session gate: an anonymous boot renders the sign-in screen (never a false-zero workspace), and the service answers `401` on every protected route. Two per-workspace roles mirror an enforced ACL - **Manager** (full CRUD, task deletion, role management, the workspace assignee) and **Developer** (creates and comments anywhere, but edits and drags only their **own** tasks). The UI hides what the role cannot do; the server remains the enforcer. See `docs/auth/` for the design package.
- **Dependencies** - a task can list **prerequisite** tasks. A task is blocked (its Done option is disabled and a "Waiting on" badge appears) until every prerequisite is Done. Circular and self-referential dependencies are rejected with a clear error, and deleting a task cleans up the references that pointed at it.
- **Stories** - full CRUD: create, edit, and delete a **story**, a thematic collection of tasks. Assign tasks to a story from the task form; a story's completion percentage auto-syncs to the share of its linked tasks that are Done (stories without linked tasks keep their manually set progress). Deleting a story keeps its tasks but unlinks them.
- **People (teams & members)** - the member directory: full CRUD for **teams** and **members**. Each member carries a **Manager / Developer** role, an effective capacity (hours per day - the timeline scales a task's estimate by it, and the Dashboard's unused-capacity card sums it), and any number of team memberships (many-to-many; a member may belong to none, which the directory shows under a **"No team"** group). Manager-only controls: the **role menu** (your own row is inert - you cannot change your own role) and the **workspace assignee**, the manager-role member responsible for the workspace - displayed to everyone, changed by managers only, and never demotable until reassigned. Deleting a member who still has tasks assigned is blocked with a notice; deleting a team removes its memberships and the members survive.
- **Projects** - full CRUD: create, edit, and delete projects (with confirmation). Each project has a name, description, status, and completion progress. Deleting a project keeps its tasks but unlinks them.
- **Task - project linking** - assign any task to a project from the task form. Projects whose tasks you change auto-sync their completion percentage to the share of linked tasks marked Done (projects without linked tasks keep their manually set progress).
- **Dogfooding** - the app was originally seeded with its own development backlog (a "BeanBoss - App Development" project, plus the teams, members, and stories that group it) so the dashboard practised what it preaches. A fresh install now starts empty (migration 0016), so you populate it with your own work.
- **Task board (Kanban)** - one column per status (Todo / In Progress / **Paused** / Done) with live per-column counts. A card opens the task's context panel (or the definition page from its menu), and changing the status there moves the card; a task with open prerequisites shows a "Waiting on prerequisites" notice and its Done option is disabled while blocked.
- **Tracker-style keys** - tasks and stories show a stable, derived key (e.g. `BB-1K2L3M`, `ST-9F3A7C`) next to their titles on the Tasks page, the board, and story cards.
- **Card states** - task rows and board cards carry a surface distinct from their enclosing container on every page. Tasks that are not Done and are past their due date get an amber warning background. The context panes use compact **read-only** task rows (status, priority, due date, assignee, blocked state); status is read-only there and only changes through the task definition page.
- **Context panes** - the list views (Tasks, Projects, Stories, People) are master-detail: clicking a row selects it and shows its context in the right pane - description, properties, its tasks as compact read-only rows, and a "new task in this project / story / for this member" button (which prefills the form). A toolbar toggle shows/hides the pane; on narrow screens it detaches as a slide-over.
- **Activity timeline** - a running log of task, project, story, team, and member changes, shown on the Dashboard as a recent-activity preview with a "View all" in-place expansion. Separately, an append-only **audit log** records who changed what, field by field, at the point of the write (SQL-queryable, uncapped) - see `docs/auth/AUDIT.md`.
- **Persistence** - every change is a REST call to the local FastAPI service, which persists the workspace to **SQLite** (`beanboss.db`, managed by alembic migrations in `backend/migrations/`). Data survives refreshes, restarts, and multiple browsers or tabs against the same service. The service enforces the dependency DAG, derived progress, the activity feed, and the role ACL; the database file is the backup unit. The service binds loopback only, so no other device on the network can reach it, and CORS is limited to an explicit origin allowlist (the app targets the API on its own host by default); if the app starts before the service, a waiting notice is shown and both the session and the board fill in automatically once the service comes up - no reload.
- **Accessibility** - keyboard-operable controls, visible focus states, labeled form fields, and accessible modal/confirm dialogs with focus trapping and focus restore.

</details>

## Project Structure

<details>
<summary>Repository layout, directory by directory (technical)</summary>

```
src/
  app/             # App Router entry (layout, page, global styles)
  components/      # Dashboard views and UI (sidebar, dashboard, tasks, board, projects, stories, people, modals)
  lib/
    types.ts       # Domain types (Task, Project, Story, Team, Member, Account, Workspace, Membership, ...)
    store.ts       # In-memory snapshot of the service state (useSyncExternalStore)
    api.ts         # REST client for the FastAPI service (all CRUD operations)
    derived-progress.ts # Shared recompute of progress from linked task status
    projects.ts    # Project progress sync (recompute from linked task status)
    stories.ts     # Story progress sync (recompute from linked task status)
    dates.ts       # Date parsing and formatting helpers
    tasks.ts       # Sorting, due-date display, and dependency (blocking/cycle) logic
    ids.ts         # Unique id generation (entity-scoped prefixes)
    styles.ts      # Shared button/field/focus class tokens
    schema.ts      # Wire document parser/serializer (browser half of the contract)
    *.test.ts      # Vitest unit tests (one per pure-logic module; npm run test:unit)
    persistence/   # schema.sql (SQLite DDL; mirrored by alembic migration 0001)
backend/           # FastAPI service (Python) - details in docs/DB_DESIGN.md
  api.py           # App factory, CORS, error mapping, router registration
  config.yaml      # Service configuration (host, port, CORS, DB path, feed cap)
  config.py        # The only place config.yaml is read (typed accessors)
  serve.py         # Launch entry point: python -m backend.serve
  routers/         # One router per resource (tasks, projects, stories, teams, members, labels, comments, activities, workspace, workspaces, accounts, auth, backups, events)
  database.py      # Connection, alembic bootstrap, transactional writes, snapshot
  authz.py         # The session dependency + the ACL matrix (Manager / Developer)
  sessions.py      # Cookie sessions (HttpOnly, SameSite=Lax, sliding expiry), password hashing, OTPs
  audit.py         # The append-only, field-level audit writer
  migrations/      # Alembic versions (1: schema DDL, 2: initial workspace data, 12-13: the auth/tenancy E-R, 15: the durable login throttle, 16: the empty-workspace re-baseline)
  tests/           # API integration tests (npm run test:api)
alembic.ini        # Alembic configuration (script location, logging)
schema/            # Pydantic models - the single source of truth for the JSON schema
  models.py        # Team/Member/Project/Story/Task/Comment/Reaction/Label/ActivityEvent + Workspace + WorkspaceDocument
  tests.py         # python3 -m schema.tests (accept/reject fixtures, migrations, round-trip)
  __main__.py      # CLI: python3 -m schema validate|roundtrip|print-schema
  fixtures/        # Shared test vectors (valid_*, migrate_*, reject_*)
  workspace.schema.json # Generated JSON Schema (python3 -m schema print-schema)
docs/
  ARCHITECTURE.md      # Root of all system design documentation - start here
  DATA_MODEL_DESIGN.md # The wire contract: models, invariants, ER diagram (Mermaid)
  DB_DESIGN.md         # Service layer: REST endpoints, SQLite schema, business rules
  auth/                # Auth & ACL design package - login, roles, wire v1.4, audit (start at docs/auth/README.md)
e2e/               # Verification tooling (see below)
```

</details>

## Verification tooling

<details>
<summary>Test and verification harnesses, and how to run each (technical)</summary>

The `e2e/` directory holds the app's verification tooling (excluded from lint and the build - it is not app code):

| Tool | Purpose | Run |
| --- | --- | --- |
| `e2e/e2e.js` | Browser end-to-end suite (Playwright + headless Chromium): the auth gate as check #0, migration-loaded workspace state, keyboard shortcuts, form validation, search, status change via the edit modal, theme cycling, full-bleed kanban + drag-and-drop, reload persistence, mobile layout, the Unassigned flow, the role-toggle round trip, the workspace-assignee demotion block, forgot-password end-to-end (the OTP is read from the service log), console errors | `BEANBOSS_PW=… node e2e/e2e.js` with the app **and** the API running (`npm run build && npm start` + `npm run start:api`) |
| `backend/tests` | API integration suite: every CRUD endpoint, business rules (cycle/self-dep/blocked-Done 409s, RESTRICT guards, SET NULL, activity feed + cap, derived progress), wire validation (422s) | `npm run test:api` |
| `src/lib/*.test.ts` | Browser unit suite (vitest, offline): the pure logic in `src/lib` - task rules (blocking, cycle, technical-task gates), the wire parser/serializer (round-trip + every rejection rule incl. the 2000-char description cap), derived progress, dates, ids - with a v8 coverage report scoped to those modules | `npm run test:unit` |
| `e2e/restart-check.js` | Restart persistence: writes a marker task via the API, kills and restarts the service process, asserts the workspace is unchanged (leaves it running) | `node e2e/restart-check.js` with `npm run start:api` running |
| `e2e/bootstrap-check.js` | The e2e security check. Asserts the deployed posture: loopback-only bind, LAN interface unreachable, allowlisted origin granted CORS, untrusted origin given no grant and its POST/PATCH/DELETE refused 403 `origin_not_allowed`, an untrusted-origin page unable to read an authenticated response, and the first-run bootstrap plus a normal authenticated workflow still working. **Hermetic:** it starts its own instance on a free port against a scratch database (`BEANBOSS_DB` + `BEANBOSS_PORT`), so it never stops a running service, never writes to `data/beanboss.db`, and signals only the process group it spawned | `npm i --no-save playwright mermaid jsdom` **in one command** (separate `--no-save` installs prune each other), then `npx playwright install chromium`, then `node e2e/bootstrap-check.js`. No password needed - it bootstraps its own throwaway account |
| `e2e/auth-gate-check.js` | The auth gate + the role-conditional UI matrix, per role: the anonymous boot, both seeded roles signing in, the §6 affordances each role must (and must not) see, the §7 member directory, the §8 workspace-assignee control, and the §10 Dashboard scoping compared against API-derived values. Creates and removes its own probe tasks/member | `BASE_URL=… API_URL=… BEANBOSS_PW=… node e2e/auth-gate-check.js` with the app and the API running |
| `e2e/auth-acl-check.js` | The auth/ACL behaviors that cannot live inside the long suite: the **Unassigned** flow (D5 - a task created with "Unassigned" persists `assignee_id: null`), the **role-toggle round trip** (§7 - the People row's role menu writes `PATCH /members/{id}/role`), the **workspace-assignee demotion block** (§8 / flagged #8 - the server's refusal string surfaces verbatim), and **forgot-password end-to-end** (D2 - the OTP is read out of the service log). Separate on purpose: rotating a password invalidates every session of that account, and the long suite's tab dies under memory pressure ~8 minutes in | `BASE_URL=… API_URL=… BEANBOSS_PW=… node e2e/auth-acl-check.js` with the app and the API running |
| `e2e/harness-auth.js` | The shared session helper the browser/API harnesses use: `apiLogin()` (one POST /auth/login, the cookie kept for the run), `installFetchSession()` (every fetch to the API carries it), `uiSignIn()` / `uiLoginGate()` (the browser side, through the real LoginView). Exits 2 when `BEANBOSS_PW` is missing - the seeded password is never recorded in the repo | (a module, not a check) |
| `e2e/make-fixtures.py` | Regenerates `schema/fixtures/*.json` (valid fixtures are written through the Pydantic exporter, so they are canonical by construction) | `python3 e2e/make-fixtures.py` from the repo root |
| `e2e/schema-crosscheck.js` | Proves the TS parser (`src/lib/schema.ts`) accepts and rejects exactly the same fixtures as the Python models | `node e2e/schema-crosscheck.js` (after building `e2e/schema-out/`) |
| `e2e/mermaid-check.mjs` | Validates that every mermaid block in every `docs/*.md` parses | `node e2e/mermaid-check.mjs` |
| `e2e/hydration-check.js` | Dev-mode check that a saved "light" theme applies at first load (`data-theme="light"`) with **no** React `<html data-theme>` hydration mismatch and **no** unstable `getServerSnapshot` warning from `useSyncExternalStore` (both are development-only, so this runs against `next dev`, not the prod build). Two phases: the anonymous boot - the auth slice's server snapshot is the `unknown` constant, so the server renders the boot skeleton and the client hydrates into it before the probe resolves into the LoginView - and the signed-in shell, where the warning counts must not grow | `BASE_URL=http://localhost:3030 BEANBOSS_PW=… node e2e/hydration-check.js` with `npm run dev` running |

Setup notes:

- The harnesses that sign in (`e2e.js`, `auth-gate-check.js`, `auth-acl-check.js`, `hydration-check.js`, `restart-check.js`, `bootstrap-check.js`) all authenticate through `harness-auth.js`, which needs the seeded demo accounts - and migration 0016 removed them, so a fresh database has no accounts and `BEANBOSS_PW` has nothing to supply. They need either a pre-0016 database or a rewrite that provisions through `POST /api/v1/auth/bootstrap` first.
- The browser suite and the Mermaid check need packages that are deliberately **not** in `package.json` (verification-only, not app dependencies): `npm i --no-save playwright mermaid jsdom`, plus a Playwright Chromium binary.
- `schema-crosscheck.js` loads the TS schema compiled into `e2e/schema-out/` (gitignored). Regenerate with: `npx tsc src/lib/schema.ts --outDir e2e/schema-out --module commonjs --target es2020 --moduleResolution node --esModuleInterop --skipLibCheck`
- The browser suite writes `e2e/bad-workspace.json` and `e2e/exported.json` on every run (both gitignored).
- The Python schema package needs `pydantic` v2: `python3 -m schema.tests`.

</details>

## Notes

- No cloud and no telemetry - the only server is the local FastAPI service on `localhost:8100`; the browser is a pure REST client and holds no workspace data.
- The time-dependent Dashboard content renders behind a `<Suspense>` boundary, as required by Next.js 16's static-shell prerendering.

