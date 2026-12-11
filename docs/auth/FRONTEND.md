# FRONTEND - login gate, role-aware UI, scoped Dashboard

Companion docs: `README.md` (decisions), `DESIGN.md` (backend contract), `TERMINOLOGY.md`. This document is the implementation contract for the frontend half of epic E39.

## 1. Bootstrap & the auth gate

`store.ts` grows an **auth slice** beside the existing workspace slices, resolved through the same `useSyncExternalStore` pattern (hydration-safe: the server snapshot is `unknown`, so the shell renders the skeleton - no mismatch, same discipline as the connection state and the E6.3 Suspense contract):

- **Boot sequence**: `GET /api/v1/auth/me` first (with `credentials: 'include'`).
  - 200 → authed: store the account + memberships + active workspace, then run today's `initWorkspace()` (load → SSE → serialized sync worker - the E38.1 convergence machinery is untouched).
  - 401 → anon: render the **LoginView** full-screen, replacing the shell (no sidebar, no topbar). No workspace load is attempted.
- **Mid-session 401** (expiry, revocation, logout elsewhere): every `api.ts` call funnels through one wrapper - a 401 response flips the auth slice to anon (the shell swaps to LoginView; the workspace store is cleared so no stale data survives the transition).
- **No-membership state**: authed but `memberships == []` → a "no workspace access" screen (flagged interpretation #6); the data endpoints would 403 `no_workspace_membership` anyway - the UI never shows a false-zero workspace.
- **Single workspace** → auto-selected (today's UX is bit-identical). **N workspaces** → the switcher UI is future scope (flagged #11); the activate endpoint exists, and the shell reads the active workspace from the auth slice (the wire's `active_workspace_id` mapped into slice state, like every other collection).
- **SSE**: `new EventSource(url, { withCredentials: true })` - cookies attach same-site. Event payloads carry `workspace_id`; the client ignores events for other workspaces (they cannot affect the active document).
- `api.ts`: every fetch sends `credentials: 'include'` (the app :3030 → API :8100 is same-site, cross-origin - the API echoes only allowlisted origins, per DESIGN §8/§9).

## 2. Login screen & forgot-password UX

**LoginView** (new `src/components/login-view.tsx`; existing token system - the quiet hairline card, `buttonPrimary`, `field` primitives, both themes AA):

- Centered card: BeanBoss mark, "Sign in" heading, **Login** field (placeholder `firstname.lastname`, `autoComplete="username"`), **Password** field (`autoComplete="current-password"`), primary "Sign in" button, "Forgot password?" link.
- Errors are the generic server string ("Invalid login or password.") in the existing inline-error style; nothing enumerates accounts.
- Enter submits; the field auto-focuses on mount (the task-definition focus precedent).

**Forgot-password flow** (same card, two steps - client-side step state, no route):

1. *Request*: the Login field again + "Send reset code". On 200 → step 2 with the **log-mode message** (D2): "If that login exists, a reset code was generated - ask your service operator for it (the service logs it)."
2. *Reset*: Login (read-only echo), **Reset code** (6 digits), **New password** + **Confirm** (policy hint: at least 8 characters) → on success return to step 1 with a success notice ("Password updated - sign in."). API errors render inline.

## 3. Session lifecycle

- The cookie is HttpOnly - **no token ever exists in JS**; the client only knows auth state via `/auth/me` and 401s. Logout = `POST /auth/logout` → the gate.
- Sliding 7-day expiry is server-side; an expired session surfaces as the mid-session 401 path (§1) - the user re-authenticates, losing nothing (the workspace reloads).

## 4. Shell chrome

- **Sidebar footer** (above the service dot): the signed-in user - display name + a role badge (**Manager** / **Developer**, the existing badge/StatusIcon visual language)
  + a **Sign out** icon button (tooltip "Sign out", the E7.3 tooltip discipline).
- The role badge also drives the UI matrix (§6) - one source: the auth slice.

## 5. Contract-layer changes (mechanical, wide)

- `types.ts`: `Owner` → `Member` (`teamIds: string[]`, `role: 'manager' | 'developer'`, `accountId: string | null`, `capacityHoursPerDay`); `Task.ownerId` → `assigneeId: string | null`; activity types `member_*`; new `Account`, `Workspace`, `Membership` types; `View`/labels unchanged.
- `schema.ts`: v1.4 parser + `migrate13()` + `member-`/`account-`/`workspace-` id patterns (DESIGN §3 - the TS half is the crosscheck-proven twin of the Python models).
- `api.ts`: routes `/members`, `/accounts`, `/workspaces`, `/auth/*`; the task payload field `assignee_id` (nullable); `credentials: 'include'` everywhere; the 401 wrapper (§1). **One wire dialect** (landed with E39.5): every endpoint - the auth ones included - speaks snake_case (AGENTS.md), so `/auth/me` answers `display_name` / `workspace_id` / `workspace_name` / `is_assignee` / `member_id` / `active_workspace_id`, `/accounts` answers `{id, login, display_name, email}`, and `reset-password` takes `new_password`. The `*FromWire` mappers turn those into the camelCase `Account` / `Membership` / `AuthMe` domain types exactly like the workspace collections - the UI never sees a snake_case field.
- `entities.ts`: `validateMemberDraft` (name required; teams multi-select optional; capacity > 0 - the owner-form rules renamed); `validateTaskDraft`: the assignee requirement is **dropped** (D5) - "Choose the assignee responsible for this task." disappears; everything else is verbatim.
- `use-workspace-mutations.ts`: owner handlers → member handlers (`requestDeleteMember` etc. - strings follow TERMINOLOGY.md); task mutations carry `assigneeId`.

## 6. Role-conditional UI matrix (mirrors DESIGN §6 - the server stays the enforcer)

Derived once in the shell from the auth slice (`role === 'manager' | 'developer'`, `myMemberId`) and passed down (the existing prop-drilling pattern - no context layer):

| Surface | Manager | Developer |
|---|---|---|
| Projects / Stories / People views | full CRUD UI | **read-only**: edit/delete buttons + "New …" buttons hidden; row hover actions hidden |
| Member form (create/edit) + role menu | ✓ | hidden |
| Task creation (board `+`, `n`, topbar, empty states, "New task in …" drill-downs) | ✓ | ✓ (any assignee) |
| Task edit surfaces (row status/priority menus, panel properties, definition page) | any task | **own-assignee tasks only** - on others' tasks: menus hidden, panel read-only, definition page unreachable (the panel's ⋯ "Edit" hides; Delete hides for every task) |
| Kanban drag | any card | **own cards only** (`draggable` set conditionally; others' cards keep click-to-open-panel) |
| Task delete (row menu, panel ⋯, definition page) | ✓ | hidden everywhere |
| Comments / reactions / label creation | ✓ any task | ✓ any task |
| Label assign/unassign (task field) | ✓ | own tasks |
| Label delete (picker), comment delete (others') | ✓ | hidden / own only |
| Workspace assignee control (§8), role management (§7), backups | ✓ | hidden |

Unassigned tasks follow the own-tasks rule (no one is the assignee → Developer-edit affordances never appear; Manager-only).

### 6.1 Affordance-matrix wiring - landed (E39.7 part 2)

The §6 predicates live in `src/lib/auth-scope.ts` and are unit-tested (`auth-scope.test.ts`). Two layers consume them:

- **`capabilities(role, myMemberId)`** - a PURE factory in `auth-scope.ts` returning the bundle (`Capabilities`: the five role-level booleans plus `editTask` / `writeComment` / `changeRole`). Pure so the bundle's shape is unit-testable in the node-environment vitest suite (no DOM, no testing-library - the repo has neither).
- **`useCapabilities()`** - `src/lib/use-capabilities.ts`, the thin `useSyncExternalStore` wrapper over the auth slice, memoized on the two derived primitives. Any component that renders a gated affordance calls it directly: **no context layer, no new prop plumbing through the shell, and the components stay role-blind in their signatures** (the pattern §6 chose).

An unresolved role (anonymous / mid-bootstrap) grants nothing, and the server snapshot is `unknown` - so a server-rendered bundle offers no control the client cannot back. The server remains the enforcer; these predicates only decide what RENDERS, and a mismatch shows up as a server 403, never as a hole.

Where each anchor landed:

| Surface | File | Gating |
|---|---|---|
| Projects | `projects-view.tsx` | "New project" (toolbar + empty state) and the row Edit/Delete on `writeEntities` |
| Stories | `stories-view.tsx` | "New story" (toolbar + empty state) and the row Edit/Delete on `writeEntities` |
| People | `people-view.tsx` | "New member" / "New team", the row Edit/Delete, the team Edit/Delete and the role menu on `writeEntities`; the workspace-assignee control on `manageWorkspace` (§8) |
| Task delete | `task-row.tsx`, `task-panel.tsx`, `tasks-view.tsx` | `deleteTask` - Manager only, every surface |
| Task edit | `task-row.tsx`, `tasks-view.tsx`, `task-panel.tsx`, `dashboard.tsx` | `editTask(task)` - a Developer on anyone else's task (and on any Unassigned task) gets passive icons, no hover actions, no ⋯ entry, and a definition page the shell refuses to open |
| Kanban drag | `board-view.tsx` | `editTask(task)` per card sets `draggable` (and the cursor); the column's `onDrop` ignores a task the session may not move |
| Comments | `task-comments.tsx` | `writeComment(comment)` for the delete menu; **the author is the signed-in Member** - the pre-auth "pick any Member" composer is gone (the service accepts whatever `author_id` it is sent, so a picker was impersonation) |
| Labels | `label-picker.tsx` (+ its three call sites) | assigning rides on `editTask(task)`; the picker's `canDelete` prop hides the entity trash for everyone but a Manager |

`TaskRow`'s hover-action group now renders **each action on its own handler** (previously `onEdit && onDelete` together), so the two matrix rows compose independently: a Developer on their own task gets Edit and no Delete, and on anyone else's task the whole group is absent. A Manager passes both, so the rendered DOM is unchanged.

**Harness:** `e2e/auth-gate-check.js` is the per-role invocation - it signs in as both seeded roles and asserts the matrix column each one must see (Manager: every write, the assignee control, the role menu, unscoped cards; Developer: those gone, own tasks editable, only own cards draggable, cards scoped to them and compared against the API's own-scope derivation). It creates two probe tasks (one per assignee) through the API and deletes them in its cleanup section, so the expectations are never hardcoded.

Also landed with part 2: the People rebuild (§7), the workspace-assignee control (§8), and the Assignee/"Unassigned" unification pass (§9 - already complete after the E39.4 cutover; verified, no further change).

## 7. People view (rebuilt on memberships)

- Nav label stays **"People"**; the page is the member directory.
- Team grouping per flagged #3: each team section lists its members; a member in several teams lists under each (directory-style duplication, acceptable at team scale); a **"No team"** group holds `team_ids == []` members (D6/flagged #1).
- Member rows: name, teams, capacity, and - from the document itself - the **role badge** and the linked account login (via `member.accountId` → `/accounts` map; logins appear here for everyone, hashes never).
- Manager-only controls: "New member" button, row Edit/Delete, and the **role menu** (`PATCH /members/{id}/role` - "Make Manager" / "Make Developer"; the current user's own row is inert with a "You can't change your own role" title - flagged #9).
- Member form: name (required), **teams multi-select** (the LabelPicker interaction pattern - checkbox list, keep-open, "No team" allowed), capacity hours (the E35.1 field, unchanged), role select (default Developer - Manager-only surface anyway).
- Delete guards follow the server strings ("reassign the N task(s) assigned to them first"); team delete now warns that memberships are removed (flagged #2).

## 8. Workspace assignee UI

- **People view header** (the workspace directory is its natural home): "Workspace assignee: {name}" + a Manager-only "Change…" control (a menu of manager-role members; `PATCH /workspaces/{id}/assignee`).
- Demoting the current assignee is blocked server-side until reassigned (flagged #8) - the role menu surfaces the server's 403 string verbatim ("Reassign the workspace assignee first.").
- Everyone sees the assignee (read); only Managers change it.

## 9. Task surfaces - "Assignee" unification + Unassigned

- Every task-surface label says **Assignee**: quick-create select (`aria-label="Assignee"`, placeholder "Unassigned"), task-definition field (required marker **removed** - D5), panel property row (already "Assignee" ✓), Tasks-view column/filter (already ✓), board card (already ✓ - the "Unassigned" warning text stays, now a real state), sub-task menus (already ✓).
- The select gains an explicit **"Unassigned"** option (empty value) in quick-create, the definition page, and the panel; the validation string drops with it.
- "No owners yet. Add one under People…" → "No members yet. Add one under People, then come back to assign it."

## 10. Developer Dashboard scoping (pure + unit-tested)

New `src/lib/auth-scope.ts` (pure functions, vitest-covered) - the shell applies it when `role === 'developer'` before handing data to `DashboardView` (the component stays role-blind, exactly as it is project-scoping-blind today):

- `tasks` → only tasks where `assigneeId === myMemberId` (drives Open tasks, Up next, Velocity, Unused capacity, and the graph).
- `projects` → only projects containing ≥1 of their tasks (Projects card count + the active subset likewise); `allProjects` (the graph filter) → the same set.
- `activity` → entityId-scoped to their tasks + those projects + the stories those tasks reference (mirroring the existing project-scoping rule).
- Unused capacity: the per-owner model (E35.1) makes this natural - roster = just them ("1 person"), available = their `capacityHoursPerDay × 7`, used = their in-window completions × their workday.
- Manager's Dashboard: untouched - exactly today's behavior.

## 11. Harness & e2e impact

- **All four harnesses authenticate**: `e2e.js`, `bootstrap-check.js`, `restart-check.js`, `hydration-check.js` log in first (one UI login per context, or the API login with a cookie jar) - the suites' API `fetch` calls carry the session.
- `e2e.js` re-base (drift logged in STATUS §6 with the no-weakening proof): `/owners` → `/members`, `owner_id` → `assignee_id`, `team_id` → `team_ids`, `owner-*` → `member-*` fixtures, `getByLabel(/Owner/)` → `/Assignee/`, "New owner" → "New member", activity message pins → `member_*` wording; the login gate becomes check #0 (unauthenticated → LoginView; a seeded account signs in).
- New checks: Developer login → Dashboard scoping (card values == API-computed own-scope derivations); Developer 403 affordances (delete hidden, others' cards not draggable, entity buttons hidden); Manager role-toggle round trip; workspace-assignee display + demotion-block message; **forgot-password end-to-end** (request → OTP read from `API_LOG` - the harness convention already exists → reset → sign in with the new password); unassigned-task flow (create with "Unassigned" → card counts follow).
- `bootstrap-check.js`: its origin-`"null"` cross-origin assertion needs a deliberate credentials-mode adjustment (browsers reject credentialed null-origin echoes) - the check's intent (the API answers off-loopback) is preserved.
- `hydration-check.js`: the LoginView must not introduce a hydration mismatch (auth state starts `unknown` → skeleton; §1).
- `schema-crosscheck` + fixtures: DESIGN §3.

## 12. Frontend test plan

- `store.test.ts`: the auth slice transitions (unknown → authed/anon), the 401 → anon reset, workspace clear on sign-out.
- `auth-scope.test.ts` (new): every scoping function against fixture workspaces (own-tasks filter, projects-with-their-tasks, activity entityId rule, capacity card).
- `schema.test.ts`: v1.4 accept/reject + the v1.3→v1.4 migration path (mirrors the Python side fixture-for-fixture).
- `entities.test.ts` / `tasks.test.ts`: member draft rules; the dropped assignee requirement; the re-based validation strings.
- Existing unit suites re-based where they pin renamed strings.