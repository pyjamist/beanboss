# TERMINOLOGY - canonical vocabulary & the deprecated map

The "Owner" concept is deprecated **completely** (decision D4): in human-visible strings, in the wire contract, in the API surface, in the ids, and in the database. This document is the single mapping between the old and new vocabularies and the drift plan for the pinned strings/tests.

## 1. Canonical vocabulary

| Concept | Wire v1.4 / DB | UI (user-visible) | Code identifiers |
|---|---|---|---|
| Person in a workspace | `members` collection / `members` table; ids `member-*` | **member(s)**; nav stays **"People"** | `Member`, `members`, `memberId` |
| Task's person | `tasks.assignee_id` (nullable) | **Assignee** / **"Unassigned"** | `assigneeId` |
| Workspace-level responsibility | `workspaces.assignee_member_id` | **Workspace assignee** | `assigneeMemberId` |
| Login identity | `accounts` table (never in the workspace document) | **Account**; "Sign in" | `Account`, `accountId` |
| Privilege | `members.role` CHECK `('manager','developer')` | **Manager / Developer (role)** - reserved; never a person, never a task field | `role`, `MANAGER`/`DEVELOPER` |
| Grouping | `teams` / `Team` (unchanged); membership via `member_teams` | **Team**; "N members" | `Team`, `teamIds` |
| Tenant root | `workspaces` / `Workspace` | (implicit - the app *is* the workspace today) | `Workspace`, `workspaceId` |

Reserved-word rule: **"Owner" appears in no user-visible string, no wire key, no route, no id, no activity type, and no error message after E39.** (Historical activity *prose* messages keep their recorded wording - the feed is a log; only `type`/`entity_type` values migrate.)

## 2. Deprecated → canonical map

| Deprecated (v1.3 and before) | Canonical (v1.4) | Layer(s) |
|---|---|---|
| role `owner` | role `manager` | new (never shipped - the auth tables are new) |
| entity `Owner` / `owners` | `Member` / `members` | wire, DB, routes, UI, code |
| `tasks.owner_id` | `tasks.assignee_id` (nullable) | wire, DB, UI ("Assignee") |
| `comment_reactions.owner_id` | `comment_reactions.author_id` (the person the reaction is BY - parallel to `task_comments.author_id`; "owner" is deprecated everywhere, so the reaction column is renamed too) | wire, DB (0013: `ALTER TABLE ... RENAME COLUMN`), FE |
| ids `owner-*` | ids `member-*` | DB, wire, fixtures |
| activity types `owner_created/updated/deleted` | `member_*` | wire enum, DB CHECK + rows |
| `entity_type: "owner"` | `"member"` | wire enum, DB |
| route `/api/v1/owners` | `/api/v1/members` | API, client, harnesses |
| error code `owner_referenced` | `member_referenced` | API |
| strings "Owner "X" added/updated/removed" | "Member "X" …" | backend activity messages |
| "New owner" / "Edit owner" / "Owner" (entity page) | "New member" / "Edit member" / "Member" | frontend |
| "Owner *" (task-definition field), `aria-label="Owner"` (quick-create) | "Assignee" (with "Unassigned" option) | frontend |
| "Choose the owner responsible for this task." | **dropped** - the assignee is optional (D5) | frontend validation |
| "No owners yet. Add one under People…" | "No members yet. Add one under People…" | frontend |
| "move or delete its N owner(s) first" | team-delete guard **replaced** by membership cascade + adapted warning (flagged #2) | backend + frontend |
| "reassign the N task(s) they own first" | "reassign the N task(s) assigned to them first" | backend |
| "Owner 'X' not found." (comment author 422) | "Member 'X' not found." | backend |
| "owner_id references unknown owner id" | "assignee_id references unknown member id" | backend |
| TS `Owner` type, `owners` props, `OwnerInput`, `validateOwnerDraft` | `Member`, `members`, `MemberInput`, `validateMemberDraft` | frontend code |
| entity kind `"owner"` (EntityDefinition) | `"member"` | frontend code |

## 3. Two "assignee" concepts - disambiguation

- **Task assignee** - 0..1 per task; any Member; `tasks.assignee_id`; UI "Assignee"/"Unassigned".
- **Workspace assignee** - 0..1 per workspace; **Manager-role only**; `workspaces.assignee_member_id`; UI "Workspace assignee".

They never appear unqualified in the same sentence; UI copy always says "task" or "workspace" beside the word.

## 4. String inventory & drift plan (from the code survey)

Frontend: `task-definition.tsx` ("Owner *" label, "No owners yet…" hint), `task-quick-create.tsx` (`aria-label="Owner"`, placeholder), `lib/tasks.ts` ("Choose the owner responsible for this task." - dropped), `people-view.tsx` ("Edit owner" title/aria, "New owner" button), `entity-definition.tsx` (kind label `owner: "Owner"`), `task-panel.tsx`/`tasks-view.tsx`/`board-view.tsx` (already "Assignee" - no change), search-view (already "People").

Backend: `owners.py`→`members.py` (3 activity messages, body-id error, delete guard), `teams.py` (guard replaced), `comments.py` (×2 author errors), `tasks.py` (`_SINGULAR`
+ unknown-reference message).

Pinned tests/e2e to re-base (drift logged in STATUS §6 with the no-weakening proof): `test_api.py` ("unknown owner", "reassign the 1 task they own first", "move or delete its 1 owner first"), `test_comments.py` (unknown author), `test_activity_messages_match_client` ("Owner "Robin Alvarez" added"), `tasks.test.ts` (validation string pin), `e2e.js:128` (`getByLabel(/Owner/)` → `/Assignee/`), plus every `/owners` path, `owner_id` field, and `owner-*` id in the harnesses.

## 5. Naming conventions for new identifiers

- Id prefixes: `workspace-*`, `account-*`, `member-*`, `member_teams` rows carry no ids (composite PK); `audit-*`, `session`/`otp` ids are internal (no public prefix).
- Routes: `/api/v1/members`, `/api/v1/accounts`, `/api/v1/workspaces`, `/api/v1/auth/*`.
- Activity types: `member_*`, `account_*`, `workspace_*`, `password_reset_*`.
- Config: the `auth:` section (DESIGN §8). Cookie: `beanboss_session`.
- TS/Python identifiers mirror the wire (`Member`, `assigneeId`, `teamIds`, `role`); wire-adjacent code never invents a third vocabulary.