# Repository Instructions

## Architecture

- The browser is a pure REST client: `src/lib/api.ts` calls the FastAPI service for every CRUD operation; `src/lib/store.ts` holds the in-memory snapshot the React UI renders (`useSyncExternalStore`).
- The service (`backend/`) owns persistence (SQLite via alembic migrations), validation (the Pydantic wire models in `schema/models.py`), authentication and the per-workspace ACL (`backend/authz.py`), and the business rules (activity feed, derived progress, dependency DAG, required project/story links, delete semantics) - one transaction per write.
- The wire contract (snake_case JSON, `schema/workspace.schema.json`) is the single source of truth shared by the service, the browser, and the CLI.
- See `docs/ARCHITECTURE.md` for the system overview and documentation map.

## Verification

For changes to application logic:

1. Run the affected test suites: `npm run test:api` (API, uv/pytest), `npm run test:unit` (browser unit tests, vitest + coverage report, offline), `python3 tests/test_sqlite_schema.py` (DDL invariants), `python3 -m schema.tests` (wire contract).
2. Run `npx tsc --noEmit`.
3. Run `npm run lint`.
4. Run `npm run build` when the change affects routing, configuration, or server code.
5. Run `node e2e/e2e.js` for UI changes (needs the API and the app running).
6. Report any command that could not be executed.

## Security

- Enforce workspace ownership on the server for every protected operation.
- Do not trust roles, limits, prices, or resource ownership supplied by the client.
- Do not log tokens, payment data, or private prompt content.
- Do not weaken validation or authorization to make a test pass.

## Database

- Do not run destructive migrations.
- Include a backfill plan when adding required fields.
- Preserve compatibility with existing rows.
- Do not edit applied migrations.

## Task conventions (roadmap backlog)

- Every **technical** task (tasks in a technical / enablement story such as *Tech Enablements*) must have a non-blank description that includes all three sections: **Definition of done**, **Acceptance Criteria**, and **Test coverage**.
- Descriptions are capped at 2000 characters by the wire schema. Do not compress a technical task definition to fit a smaller budget - use the room to write a complete, unambiguous definition (the three sections above, each specific enough to verify).
- Before a task is moved to **Done**, its **Test coverage** section must be updated with the actual test metrics achieved (suites, counts, and files exercised) - not the planned coverage.
- **Enforced in the app:** a task is technical when it is grouped under a story whose name contains "Tech" or "Enablement" (e.g. *Tech Enablements*). The task form blocks saving a technical task without the three sections, and disables the Done option (with a notice) while its Test coverage still carries the "…before marking Done" placeholder.
- There is no "seed data" concept: **alembic migrations** (`backend/migrations/versions/`) record the schema (migration 1) and the *initial* workspace (migration 2) - and nothing else. Runtime board changes are plain DML through the REST API, never migrations; the activity feed is the change log and the database file is the source of truth for the current state. A new data migration is only for a deliberate re-baseline of the initial workspace. Never hand-edit the live database; when the recorded initial data changes, keep the workspace-state assertions in `e2e/e2e.js` in sync (done/open counts).

## Commits

- Commit subject: imperative, max 72 chars, no body unless the why is not obvious from the diff.

## Completion Report

Report:

- User-visible behavior
- Modified files
- Commands and results
- Acceptance criteria status
- Assumptions
- Known limitations
- Remaining risks
