# BeanBoss - System Architecture

## What BeanBoss is

A local developer-productivity dashboard (teams, members, projects, stories, tasks, activity) that dogfoods its own backlog. It is behind a sign-in gate with two per-workspace roles (**Manager** / **Developer**) mirrored by an enforced server-side ACL. The data lives in a **SQLite database owned by a local FastAPI service**; the browser is a pure REST client - it holds no workspace data.

## System overview

```mermaid
flowchart LR
    subgraph Browser["Browser - Next.js on :3030"]
        UI["React UI<br/>(src/components)"]
        STORE["src/lib/store.ts<br/>in-memory snapshot"]
        CLIENT["src/lib/api.ts<br/>REST client"]
    end
    subgraph Service["FastAPI service - uvicorn on :8100"]
        API["backend/routers/*<br/>one router per resource"]
        WIRE["schema/models.py<br/>Pydantic wire models"]
        DBLAYER["backend/database.py<br/>transactions"]
    end
    DB[("data/beanboss.db<br/>SQLite")]
    CONTRACT[["wire contract 1.4<br/>docs/DATA_MODEL_DESIGN.md + docs/auth/DESIGN.md"]]

    UI --> STORE --> CLIENT
    CLIENT -->|JSON, wire format| API
    API --> WIRE --> DBLAYER
    DBLAYER --> DB
    WIRE -. validates .- CONTRACT
```

Key property: **one source of truth** (the SQLite file), **one contract** (the v1.4 wire document), **one writer** (the service). The browser renders server answers; it never computes progress or activity events.

## Documentation map

| Document | Scope |
|---|---|
| `docs/ARCHITECTURE.md` (this file) | System overview, repository layout, runtime, documentation index |
| `docs/DATA_MODEL_DESIGN.md` | The wire contract: Pydantic models, the JSON document format, the invariants, the ER diagram and the import migration chain - shared by the service, the browser, and the CLI. Current format **v1.4** |
| `docs/DB_DESIGN.md` | The service layer: every FastAPI route (with the ACL each needs), the SQLite schema and ER diagram, business rules, delete semantics, migrations, and the testing matrix. The auth/tenancy *design* lives in `docs/auth/` |
| `docs/auth/` | The **Authentication & Access Control** design package - the current authority for login, roles, sessions, the ACL matrix, wire v1.4, the workspace entity, the audit log and the deprecated-vocabulary map. Entry point: `docs/auth/README.md` (decisions D1 - D8 + the flagged interpretations), then `DESIGN.md` (backend), `FRONTEND.md` (the auth gate, the role UI matrix, the People rebuild), `AUDIT.md`, `TERMINOLOGY.md` |

Rules for the tree:

- This file is the single entry point; a new design doc gets a row in the map above plus a "Root: `docs/ARCHITECTURE.md`" header line.
- A detail lives in exactly one place; other docs link instead of repeating.
- Diagrams are mermaid and must parse - `node e2e/mermaid-check.mjs` covers every mermaid block in every markdown file under `docs/`.
- **No third-party product names as design references.** Describe a look, a density, or an interaction pattern generically - "a modern task app", "modern-app style", "a common SaaS export convention" - and never name a commercial product. This applies to docs, code comments, wire-contract `description` strings, mockups **and binary assets** (an embedded metadata manifest inside a PNG counts). Enforced by `npm run check:brand` (`npm run check:brand:history` also pickaxes every revision); the `scripts/hooks/pre-commit` hook runs it on every commit - enable per clone with `git config core.hooksPath scripts/hooks`. Documented exceptions: **typeface names** (a font is not an app - `Inter`, `DM Sans`, `Anybody`, `Geist` appear in live CSS stacks), and **`next/font/google`** (an import path, not a reference). The product's former name was also listed as an exception until 2026-12-11, when an operator waiver retired it: the legacy entity ids, the legacy backup-file prefix and the legacy theme-key shim were all removed (see migration `0014_rename_legacy_identifiers.py`).

## Repository layout

```
src/            # Browser app (Next.js)
  app/          # App Router entry (layout, page, styles)
  components/   # Views and UI (dashboard, tasks, kanban, projects, stories, people, modals)
  lib/
    types.ts        # Domain types (Task, Project, Story, Team, Member, Account, Workspace, Membership, ...)
    api.ts          # REST client for the FastAPI service (every CRUD operation; credentials: 'include' + the 401 hook)
    auth.ts         # The auth slice: the /auth/me bootstrap (with outage retry), sign-in/out, the role helpers
    auth-scope.ts   # The role-conditional UI matrix (pure predicates) + the Developer Dashboard scope
    use-capabilities.ts # useCapabilities() - the matrix as a hook over the auth slice
    store.ts        # In-memory snapshot of the service state (useSyncExternalStore)
    schema.ts       # Wire-format parser/serializer (browser half of the contract; v1.4 + the migrate13 chain)
    persistence/    # schema.sql (a readable mirror of the applied alembic DDL)
    (dates, ids, tasks, projects, stories, derived-progress, styles)
backend/        # FastAPI service (Python 3.11+, uv-managed)
  api.py          # App factory, CORS origin allowlist + Origin guard, error mapping, router registration
  config.yaml     # Service configuration (host, port, CORS, DB path, feed cap, auth/session/OTP knobs)
  config.py       # The only place config.yaml is read (typed accessors)
  serve.py        # Launch entry point (python -m backend.serve; host/port from config)
  authz.py        # The session dependency (fail-closed allowlist) + the ACL matrix
  sessions.py     # Cookie sessions, password hashing, the log-delivered reset OTPs
  audit.py        # The append-only, field-level audit writer
  routers/        # One router per resource: tasks, projects, stories, teams, members, labels, comments, activities, workspace, workspaces, accounts, auth, backups, events
  database.py     # Connection, alembic bootstrap, transactional writes, snapshot assembly
  migrations/     # Alembic versions (1: schema DDL, 2: initial workspace, … 12-13: auth/tenancy + the v1.4 E-R)
  tests/          # API integration tests
  pyproject.toml  # Python dependencies (uv) - `make setup` / `uv sync`
alembic.ini     # Alembic configuration
Makefile        # One-command dev environment (dev/stop/restart/test/migrate/clean)
scripts/        # dev.sh + stop.sh (API + app process orchestration)
schema/         # Pydantic wire models - single source of truth for the JSON contract
  models.py, tests.py, __main__.py (validate | roundtrip | print-schema), fixtures/
  workspace.schema.json
docs/           # Design documentation (this file is the root)
tests/          # DDL invariant tests (python3 tests/test_sqlite_schema.py)
e2e/            # Verification tooling (Playwright e2e, cross-checks, fixture generator)
data/           # beanboss.db (gitignored; override with BEANBOSS_DB)
```

## Runtime

Two local processes, nothing else - `make dev` starts both in one command (it syncs the uv-managed Python environment and installs the npm dependencies when `node_modules` is missing, so a fresh pull needs no separate install step; `make setup` does the Python half up front):

| Process | Command | Port | Notes |
|---|---|---|---|
| Browser app | `npm run dev` or `npm run build && npm start` | 3030 | Next.js; talks to the API through `src/lib/api.ts` |
| API service | `npm run dev:api` or `npm run start:api` (`uv run python -m backend.serve`) | 8100 | Owns the configured database (`data/beanboss.db`); WAL mode; host/port/CORS from `backend/config.yaml`; binds loopback only and serves an explicit origin allowlist **with credentials** (the session cookie is HttpOnly + SameSite=Lax) |

Environment:

- `NEXT_PUBLIC_API_BASE_URL` - where the browser reaches the API (default: the host serving the page, on the API's port).
- `BEANBOSS_DB` - environment override of the configured database path (the value itself lives in `backend/config.yaml`).

**Service configuration.** Every backend knob - bind host and port, CORS policy, database path, activity-feed cap - lives in `backend/config.yaml` and is read exclusively through `backend/config.py`; the launch entry point (`backend/serve.py`) takes its host/port from there, so the Makefile, `scripts/dev.sh`, the npm scripts, and the e2e harnesses never hardcode them.

Every mutation follows one shape: browser `POST`/`PATCH`/`DELETE` → Pydantic validation (422 on bad wire) → **one SQLite transaction** (entity change + activity event + progress recompute; 409 on business-rule violations) → `200`/`204` → the browser re-fetches `GET /api/v1/workspace` and re-applies the snapshot. The full sequence diagram and the endpoint tables live in `docs/DB_DESIGN.md` §2 - 3.

**First run:** the service applies its alembic migrations at startup (schema, then the recorded initial workspace - re-baselined to EMPTY by migration 0016, which keeps only the root `workspaces` row so the first insert has a tenant to hang off). A brand-new checkout therefore starts with nothing to browse: `make dev` installs any missing dependencies, and the first page load shows **Create your workspace**, where the first account created becomes the Manager and signs you in (`e2e/bootstrap-check.js` covers this flow). The bootstrap retries with capped backoff while the service is down (a waiting banner is shown), so the app may start before the API.

## Verification

The README's "Verification tooling" section is the runbook; the suites are: API integration (`npm run test:api`), DDL invariants (`python3 tests/test_sqlite_schema.py`), wire contract (`python3 -m schema.tests` + `node e2e/schema-crosscheck.js`), browser unit (`npx vitest run`), types and lint (`npx tsc --noEmit`, `npm run lint`), and - against a running app **and** API - the e2e harnesses: `node e2e/e2e.js` (the full stack), `node e2e/auth-gate-check.js` (the role matrix, per role), `node e2e/auth-acl-check.js` (the server-side enforcement), `node e2e/restart-check.js` (persistence across a restart), `node e2e/hydration-check.js`, `node e2e/bootstrap-check.js` (recovery when the API starts after the app), and diagram parsing (`node e2e/mermaid-check.mjs`).

The e2e harnesses need `BEANBOSS_PW` (the seeded password, recorded nowhere) and should run against a scratch database (`BEANBOSS_DB=…`) when the live one matters.

**Dependency and secret audits** (security review, 2026-12-11). Neither tool is a project dependency, so install them where you run the audits:

| Check | Command | Notes |
|---|---|---|
| Python advisories | `uv export --no-emit-project --format requirements-txt > /tmp/reqs.txt && pip-audit -r /tmp/reqs.txt --no-deps` | `pip-audit` via `uv tool install pip-audit`. Reads the resolved lock, so it audits what actually runs |
| Node advisories | `npm audit --omit=dev` | The `--omit=dev` form is the one that matters: it audits the shipped tree |
| Secrets in history | `gitleaks git .` | Scans every commit. Use this form, not `gitleaks detect --no-git --source .` |

The `--no-git` form scans the whole working directory and reports Next.js build-cache files under `.next/` as `generic-api-key` findings. Those are gitignored false positives - scan the git tree so the result means something.

**Pinned versions are deliberate.** `fastapi==0.168.0` is the floor that clears the starlette advisories (`PYSEC-2026-161`/`-248` - unvalidated `Host` and request-path headers - plus form-parsing and `StaticFiles` ones this JSON-only API does not exercise), and `pytest==9.2.0` clears `PYSEC-2026-1845`. Bumping either needs the full suite re-run: starlette moved 0.46 → 1.x across that change.
