# Authentication & Access Control - design package

**Status: implemented (epic E39 landed).** This directory is the single design source of truth for the **"User Login"** story (workspace story under *BeanBoss App Dev*, tasks E39.1 - E39.8). Implementation follows these documents; if code and docs diverge, the docs are updated first (roadmap change-control applies).

## Scope

- BeanBoss user authentication: login accounts, roles, forgot-password (OTP), sessions.
- ACL: two roles - **Manager** and **Developer** - enforced server-side; the UI mirrors.
- Complete deprecation of the "Owner" terminology: wire **v1.4** renames Owner→**Member**, `tasks.owner_id`→`assignee_id` (optional), `/owners`→`/members`, `owner-*` ids→`member-*`, `owner_*` activity types→`member_*`. DB migrations rename in place - rows preserved.
- Multi-tenancy readiness: a **Workspace** entity; tenant data carries `workspace_id`; the session holds an active workspace; roles are per-workspace.
- **Workspace assignee**: the workspace-level responsibility, held only by a Manager-role Member of that workspace.
- Append-only **audit log** - point-in-time who-changed-what, field-level, SQL-queryable, uncapped.

Not covered (future): workspace creation/invite flows, a multi-workspace switcher UI (endpoints are ready), audit analytics UI, SSO/social login.

## Confirmed decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | **httpOnly cookie sessions** - server-side `sessions` table, `SameSite=Lax`, 7-day sliding; CORS `allow_credentials` flips to true | EventSource can't send headers; instant revocation; XSS-resistant |
| D2 | **OTP delivered to the service log** (structured log line; local mode) | No email infrastructure or addresses exist; the operator reads the log |
| D3 | **Developer writes are own-tasks-only** - create unrestricted; comments/reactions/label creation on any task; task deletion denied | Product spec + clarification |
| D4 | **Full "Owner" deprecation** - wire v1.4 + DB + API renamed end-to-end; v1.3 exports stay importable via the parser's migration path | Product spec |
| D5 | **Assignee genuinely optional** - nullable in DB + wire; "Unassigned" UI option; the required-validation is dropped | E-R: Task has 0..1 Assignee |
| D6 | **Member↔Team many-to-many** - `member_teams` junction; wire `team_ids` | E-R refinement |
| D7 | **Multi-tenancy ready** - Workspace entity; `workspace_id` on tenant tables; role lives on the Member (per-workspace); session carries the active workspace | E-R refinement |
| D8 | **Workspace assignee** - `workspaces.assignee_member_id`, Manager-role only | Product spec |

## Canonical E-R

```
Workspace ──1..*── Team
    │        │
    │        └──*──*── Member ──0..1── Account ──1..*── Session
    │                  │  (role:         (global       (active
    │                  │   Manager |      identity)     workspace)
    │                  │   Developer)
    │                  └── capacity, team memberships
    ├── assignee_member_id → Member   (Manager-role only; nullable)
    ├──*── Project ──*── Task ──0..1── Member   (task assignee: ANY Member)
    └──*── Story, Label, Activity, AuditEvent   (all carry workspace_id)
```

## Vocabulary (quick reference - the full map lives in TERMINOLOGY.md)

| Term | Meaning |
|---|---|
| **Member** | a person **in a workspace** (wire/DB `members`; carries role, capacity, team memberships, optional account link) |
| **Assignee** (task) | the 0..1 Member a task is assigned to (`tasks.assignee_id`, nullable) |
| **Workspace assignee** | the 0..1 Manager-role Member responsible for the whole workspace |
| **Account** | the global login identity (`accounts`; login format `firstname.lastname`) |
| **Role** | per-workspace: **Manager** \| **Developer** (a property of the Member) |
| **Team** | unchanged grouping entity; many-to-many membership |

"Owner" is deprecated everywhere: the role became **Manager**, the person entity became **Member**, the task field became **Assignee**, ids became `member-*`.
## Document map

| File | Contents |
|---|---|
| `DESIGN.md` | Backend: DDL, migrations 0012/0013, wire v1.4, auth flows, endpoints, ACL matrix, security, config, seed |
| `FRONTEND.md` | Auth gate + login/reset UX, session lifecycle, role-conditional UI, People/member surfaces, Dashboard scoping, harness impact |
| `AUDIT.md` | Audit schema, granularity rules, write points, SQL cookbook for point-in-time queries |
| `TERMINOLOGY.md` | Canonical vocabulary, the deprecated-term map, string inventory + drift plan |

## Flagged interpretations (adopted; a veto means a doc update before implementation)

1. Member→Team minimum is **0** (a Member may have no team; `team_ids` may be empty).
2. Team delete **cascades memberships** (members survive; the confirm message adapts) - replaces today's blocking guard.
3. People view keeps team grouping; members list under each team plus a **"No team"** group.
4. **Bean Boss** seeds as Member + Manager Account (`bean.boss`) and becomes the initial workspace assignee.
5. `GET /accounts` is readable by any authenticated user (logins power People badges); role changes are Manager-only.
6. An Account may exist without a Member (it can sign in and sees "no workspace access" until granted a membership).
7. Activity history: `type`s are migrated (`owner_*`→`member_*`); prose messages stay as recorded.
8. Demoting the current workspace assignee is **blocked until reassigned** (explicit; no silent invariant breaks).
9. Self role-change is refused (lockout guard).
10. The backups router is Manager-only.
11. Workspace creation/invite/switcher **UI** is future scope; endpoints exist; single-workspace auto-selection keeps today's UX unchanged.

## Security posture change (documented consequence)

The service historically "carries no secrets" (README / DB_DESIGN notes) - with accounts it carries password hashes and session credentials. CORS now uses an **explicit `allow_origins` allowlist** (`http://localhost:3030`, `http://127.0.0.1:3030`) with `allow_credentials: true`; the earlier `.*` regex was removed by the 2026-12-11 security review, and `api.py`'s Origin guard refuses a mutating request whose `Origin` is not listed. Cookies are `HttpOnly; SameSite=Lax; Path=/`, with `Secure` controlled by `auth.cookie_secure` - off for the default plain-http localhost deployment (a `Secure` cookie is never sent over http, so enabling it there breaks sign-in), on for an HTTPS deployment. Logs never carry passwords or hashes; the OTP is logged by design (D2) **only while `auth.log_otp_codes` is true**, and setting it false logs a suppression event instead of the code. Details: DESIGN.md §Security.

## Status

- Design: approved - decisions D1 - D8 and the flagged interpretations above.
- Workspace: story **"User Login"** under *BeanBoss App Dev*, tasks **E39.1 - E39.8** (landed).
- Implementation: **complete.** Accounts, cookie sessions, the OTP reset flow, persistent login throttling (migration 0015) and the Manager/Developer ACL are all in the service and covered by `backend/tests/test_auth.py`, `test_bootstrap.py` and `test_acl.py`.
- Migration 0013 embedded only the argon2id hashes of one shared default password whose value is deliberately recorded **nowhere in this repo** (product-owner instruction). Migration 0016 later re-baselined the initial workspace to empty, so a **fresh install has no accounts at all**: the first account is created through the app's "Create your workspace" screen (`POST /api/v1/auth/bootstrap`, one-shot, `409` thereafter) and becomes the Manager. An install that already had sessions keeps its rows - 0016 only empties a database that has never had one.