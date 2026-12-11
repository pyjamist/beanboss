# AUDIT - point-in-time who-changed-what

Companion docs: `README.md` (decisions), `DESIGN.md` (backend). This document is the implementation contract for the audit layer (E39.5).

## 1. Requirement & relationship to the activity feed

Product requirement (verbatim): *"The db must be able to support point-in-time who-changed-what type audit sql queries. No need to build any analytics api/frontend at this point though."*

- The existing **activities feed is not the audit trail**: it is capped at 50 events (`activity.max_events`), carries no actor, and its messages are prose for humans. It stays exactly as it is (the user-facing Recent-activity card; E39.3 migrates its `type`/`entity_type` values to the `member_*` vocabulary - prose messages are history and stay as recorded).
- The **audit trail is a separate, append-only, uncapped table** (`audit_events`) with actor attribution and field-level change data. No API or UI is built for it (per the requirement) - it is queried with SQL, directly or through the backups.

## 2. Schema & granularity rules

```sql
CREATE TABLE audit_events (
  id           TEXT PRIMARY KEY,          -- audit-<uuid>
  actor_id     TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  action       TEXT NOT NULL,
  entity_type  TEXT,                      -- task/project/story/team/member/label/
                                          -- task_comment/comment_reaction/workspace/account
  entity_id    TEXT,
  changes      TEXT,                      -- JSON - see the rules below
  timestamp    TEXT NOT NULL              -- service clock, ISO-8601 UTC Z (second precision)
);
CREATE INDEX idx_audit_events_timestamp ON audit_events(timestamp);
CREATE INDEX idx_audit_events_entity    ON audit_events(entity_type, entity_id);
CREATE INDEX idx_audit_events_actor     ON audit_events(actor_id, timestamp);
```

Granularity rules (one row per mutation, written in the **same transaction** as the mutation itself):

| Mutation kind | `changes` content |
|---|---|
| **Create** | `null` - the row exists and is the record; `action` + `entity_id` identify it |
| **Update** | JSON array of **field-level diffs**: `[{"field": "status", "before": "todo", "after": "done"}, …]` - only fields that actually changed. Computed **stored-before vs stored-after** (the database's own view, which the routers already have in hand), not against the incoming document: service-stamped bookkeeping then never reads as an actor change. `updated_at` and `status_changed_at` are excluded by `audit.DEFAULT_DIFF_IGNORE` (the former rides on every write; the latter mirrors `status`, which is in the diff). |
| **Delete** | JSON **full-row snapshot** of the deleted entity - the audit row is the only surviving copy |
| Auth/workspace events | action-specific (see §4) |

`actor_id` = the session's account (NULL only for system/seed events and failed logins); `workspace_id` = the mutation's workspace (NULL for account-level events such as login).

**Ordering.** `timestamp` is second-precision (the service clock, like every other column in the database), so rows written in the same second tie. `rowid` is SQLite's monotonic insertion counter for a table with a TEXT primary key, so **`ORDER BY timestamp, rowid` is the deterministic read order** - the queries in §6 use it, and any replay that reconstructs an entity's state at a moment must use it too (two events in the same second are otherwise arbitrary).

## 3. Write points

Every mutating router writes its audit row **inside the existing transaction** (the same `with conn:` block that makes the mutation atomic - audit and data commit or fail together):

| Router | Actions |
|---|---|
| tasks | `task_created` / `task_updated` / `task_deleted` |
| projects, stories, teams | `project_*`, `story_*`, `team_*` (create/update/delete) |
| members (ex-owners) | `member_created` / `member_updated` / `member_deleted`; `member_role_changed` |
| labels | `label_created` / `label_deleted` |
| comments | `comment_created` / `comment_deleted`; `reaction_added` / `reaction_removed` |
| workspaces | `workspace_assignee_changed` |
| auth (E39.4) | §4 |

The writer is one shared helper (`database.insert_audit(conn, …)` or an `audit.py` module) so every router uses identical field-diff/snapshot logic; diff computation for updates reuses the row the routers already fetch for their guards (no extra read).

## 4. Auth & session events

| Action | actor_id | changes |
|---|---|---|
| `account_login` | the account | `null` (or `{"workspace_id": …}` context) |
| `account_login_failed` | NULL | `{"login": "<attempted>", "reason": "bad_password" \| "throttled"}` - never the password |
| `account_logout` | the account | `null` |
| `password_reset_requested` | the account - NULL when the login is unknown (the trail still records the attempt; see the note) | `{"login": …}` |
| `password_reset_completed` | the account | `null` |
| `password_reset_failed` | the account when the login exists, else NULL | `{"login": …, "reason": "no_code" \| "already_used" \| "expired" \| "attempts_exhausted" \| "bad_code"}` |
| `workspace_activated` | the account | `{"from": …, "to": …}` |
| `account_provisioned` (seed) | NULL | `{"login": …, "role": …}` |

Note (enumeration hygiene): the audit log is operator-only data, so recording `password_reset_requested` with the attempted login is acceptable even for unknown logins (actor NULL) - it gives the operator a trail of reset attempts; it is never exposed through any API.

## 5. Cap, retention, append-only

- **No cap** - unlike the activities feed (50), audit rows are never pruned by the app. Growth is bounded by real usage on a local SQLite file; retention is an operational concern (the existing scheduled **backups** capture the whole file).
- The application contains **no UPDATE or DELETE code path** for `audit_events` (grep-enforced by review; `wipe_all` in the test fixtures is the only exception and is test-only).
- Optional hardening (flagged, not scheduled): SQLite `BEFORE UPDATE/DELETE` triggers that `RAISE(ABORT)` on the table - cheap insurance against accidental hand-edits.

## 6. SQL cookbook (the requirement, verbatim capability)

```sql
-- Who changed task X, ever (the canonical who-changed-what query):
SELECT timestamp, actor_id, action, changes
FROM audit_events
WHERE entity_type = 'task' AND entity_id = 'task-x'
ORDER BY timestamp, rowid;

-- Every change by user Y in a window:
SELECT timestamp, entity_type, entity_id, action, changes
FROM audit_events
WHERE actor_id = (SELECT id FROM accounts WHERE login = 'maya.chen')
  AND timestamp BETWEEN '2026-12-01T00:00:00Z' AND '2026-12-31T00:00:00Z'
ORDER BY timestamp, rowid;

-- Who touched projects in workspace W last week:
SELECT actor_id, COUNT(*) AS n
FROM audit_events
WHERE entity_type = 'project' AND workspace_id = 'workspace-beanboss'
  AND timestamp >= '2026-12-02T00:00:00Z'
GROUP BY actor_id;

-- Point-in-time: the change history as of a moment (replay basis):
SELECT timestamp, actor_id, action, entity_type, entity_id, changes
FROM audit_events
WHERE timestamp <= '2026-12-09T00:00:00Z'
ORDER BY timestamp, rowid;   -- replay the diffs per entity to reconstruct its state at T

-- What exactly changed on task X, field by field (newest first):
SELECT audit_events.timestamp,
       json_each.value ->> '$.field'  AS field,
       json_each.value ->> '$.before' AS before,
       json_each.value ->> '$.after'  AS after
FROM audit_events, json_each(audit_events.changes)
WHERE audit_events.entity_type = 'task' AND audit_events.entity_id = 'task-x'
  AND audit_events.action = 'task_updated'
ORDER BY audit_events.timestamp DESC, audit_events.rowid DESC;
-- (json_each contributes its own rowid, so every bare column name must be
--  qualified with audit_events. - SQLite rejects an ambiguous one.)

-- Role history & workspace-assignee history:
SELECT timestamp, actor_id, changes FROM audit_events WHERE action = 'member_role_changed';
SELECT timestamp, actor_id, changes FROM audit_events WHERE action = 'workspace_assignee_changed';

-- Sign-in activity per account:
SELECT timestamp, changes FROM audit_events WHERE action = 'account_login' ORDER BY timestamp DESC, rowid DESC;
```

## 7. Seed & migration notes

- The audit table is created **empty-history-clean** in migration 0012; audit begins at the first post-upgrade mutation - there is **no backfill** (pre-auth history has no actor to attribute; the activities feed remains the record of that era).
- Migration 0013's seed writes `account_provisioned` rows (one per seeded account) + `member_role_changed`/`workspace_assignee_changed` seed rows (actor NULL = system).

## 8. Test plan (backend/tests/test_audit.py)

- Every mutation router writes exactly one row with the right action/entity/diff (table-driven over the routers); deletes snapshot the full row.
- Actor attribution: the session's account; failed logins carry the attempted login with a NULL actor; the audit row and the mutation commit/rollback **together** (a failed mutation leaves no audit row).
- Role change, assignee change, login/logout, forgot/reset produce their rows (§4).
- `changes` JSON is valid JSON and reflects only actually-changed fields (an update that changes nothing writes `[]`… or no diff fields - pinned in the test).