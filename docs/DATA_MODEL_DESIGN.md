# BeanBoss Data Model - Wire Contract (Pydantic-based)

**Root: `docs/ARCHITECTURE.md`.** Status: **implemented** - `schema/models.py` is the single source of truth for the wire document. The FastAPI service, the browser parser (`src/lib/schema.ts`), and the CLI all validate against these models; `schema/workspace.schema.json` is generated from them.

This document describes the contract **as it stands**: the per-workspace document with `members`, the optional task `assignee_id`, labels, the sub-task tree, discussion (comments + reactions), and the activity feed. The current `schema_version` is **`1.4`**; the importer accepts `0.1` through `1.3` and migrates them forward (§3.4), so an older export still loads and re-exports canonically.

Vocabulary is canonical per **`docs/auth/TERMINOLOGY.md`**: the person entity is a **Member** (a person *in a workspace*), the task field is the **Assignee**, and "Owner" is deprecated everywhere - wire, database, API and UI. The auth entities that live outside the workspace document (Accounts, Sessions, reset OTPs, the audit log) are specified in **`docs/auth/DESIGN.md`** and **`docs/auth/AUDIT.md`**; §10 maps this model onto the relational projection.

## 1. Goal

Design the persisted data model for BeanBoss's **Workspace / Teams / Members / Projects / Stories / Labels / Tasks / Discussion / Activity** so that a workspace can be **exported to and imported from a JSON file unambiguously**. The schema is specified once, authoritatively, as **Pydantic v2 models** (Python), using Pydantic's own JSON serialization for the wire format.

Deliverables (all shipped):

- `schema/` - a small Python package (the single source of truth):
  - `models.py` - Pydantic models + the cross-entity validators + the import migration chain
  - `__main__.py` - CLI: `validate FILE`, `roundtrip FILE`, `print-schema`
- `schema/workspace.schema.json` - the generated JSON Schema (for docs/tooling)
- `schema/fixtures/` - valid + invalid sample files used by both the Python and TypeScript validators (§7)
- The browser app imports/exports **exactly** this format (`src/lib/schema.ts`).

Environment note: Python 3.14.3 with pydantic 2.12.5 is already available; nothing needs to be installed. No global installs; the package runs as plain modules from the workspace.

## 2. Why Pydantic as the source of truth

- One executable spec: validation rules, field constraints, and the serialized shape all live in a single module. JSON Schema is *generated* from it (`model_json_schema()`), never hand-maintained.
- Unambiguous import: `import_workspace(text)` is the importer - a version gate, the ordered migrations, then `WorkspaceDocument.model_validate`. Every rule (types, enums, ranges, FK integrity, acyclicity) is enforced in one place, with precise per-field error locations.
- Unambiguous export: `export_json()` with a fixed field order is the exporter. Round-trip is idempotent by construction.
- The TypeScript side is a *consumer* of the format (it needs its own runtime parser for the browser), but it must accept/reject exactly what the Pydantic model does - proven by shared fixtures, not by convention (§7).

## 3. ER model

```
WorkspaceDocument  (root; versioned envelope - one workspace per document)
├── workspace: Workspace          PK: id - the document's root block
│    └── assignee_member_id ───────► Member.id
│          N:1, NULLABLE. The workspace-level responsibility: a manager-role
│          Member OF THIS workspace, or null. App-enforced (SQLite cannot
│          express a cross-table CHECK; the file validator has no role context
│          beyond the document).
├── teams:     Team[]             PK: id
├── members:   Member[]           PK: id  (a person IN the workspace)
│    ├── team_ids: Team.id[]       M:N through the member_teams junction
│    │     REQUIRED key, MAY BE EMPTY - a member with no team is valid
│    │     (D6 / flagged #1). Delete team -> the memberships cascade; the
│    │     members survive.
│    ├── role: "manager" | "developer"   per-workspace privilege (REQUIRED)
│    ├── capacity_hours_per_day       effective hours/day (0 < h <= 24, default 8)
│    └── account_id ───────────────► accounts.id (AUTH DOMAIN - outside this
│          document; a plain nullable reference, pattern-checked by the service,
│          never by the file validator. Nullable: no account, no sign-in.)
├── projects:  Project[]          PK: id
├── stories:   Story[]            PK: id
├── labels:    Label[]            PK: id  (timestamp-free by design)
├── tasks:     Task[]             PK: id
│    ├── assignee_id ──────────────► Member.id
│    │     N:1, NULLABLE - "Unassigned" is a first-class state (D5).
│    │     Delete member -> SET NULL (the tasks survive, unassigned).
│    ├── project_id ───────────────► Project.id
│    │     N:1, REQUIRED. Delete guard RESTRICT.
│    ├── story_id ─────────────────► Story.id
│    │     N:1, REQUIRED. Delete guard RESTRICT.
│    ├── parent_id ────────────────► Task.id
│    │     Nullable self FK: the sub-task tree. Single-parent, no self-parent,
│    │     acyclic at any depth. Delete parent -> SET NULL (children orphan to
│    │     the top level).
│    ├── depends_on: Task.id[]
│    │     M:N self-reference (edges stored on the dependent side).
│    │     Constraints: unique, no self-reference, acyclic (a DAG).
│    │     Delete task -> the id is removed from every referencing list.
│    ├── label_ids: Label.id[]     M:N; unique; delete label -> links cascade
│    ├── status_changed_at           server-owned: when the task last entered its
│    │                             current status (the client echoes it, the
│    │                             service never trusts the value it is sent)
│    └── estimated_effort_hours      planning estimate (0 < h, default 8)
├── taskComments:  TaskComment[]  PK: id
│    ├── task_id ──────────────────► Task.id      delete task -> CASCADE
│    └── author_id ────────────────► Member.id    NULLABLE; delete member ->
│          SET NULL (the comment survives, rendered "Former member")
├── commentReactions: CommentReaction[]  PK: id
│    ├── comment_id ───────────────► Comment.id   delete comment -> CASCADE
│    ├── author_id ────────────────► Member.id    delete member -> CASCADE
│    └── emoji                    one of the six-emoji allowlist; at most ONE
│                                 per (comment, author, emoji) - the UI toggles
│                                 instead of stacking
└── activities: ActivityEvent[]   PK: id
     └── (entity_type, entity_id) ──► Team.id | Member.id | Project.id |
                                    Story.id | Task.id
           Optional soft reference (entity_id nullable); the event keeps a
           denormalized human-readable label so history stays readable after
           the referenced entity is deleted.
```

### ER diagram

```mermaid
erDiagram
    WORKSPACE_DOCUMENT {
        string schema_version PK "MAJOR.MINOR; currently 1.4"
        datetime exported_at "set on every export"
    }

    WORKSPACE {
        string id PK "pattern workspace-[a-z0-9-]+"
        string name "1-80 chars"
        string assignee_member_id FK "nullable; a manager-role Member of this workspace"
        datetime created_at "ISO-8601 UTC"
        datetime updated_at "ISO-8601 UTC"
    }

    TEAM {
        string id PK "pattern team-[a-z0-9-]+"
        string name "1-80 chars, required"
        string description "0-300 chars"
        datetime created_at "ISO-8601 UTC"
        datetime updated_at "ISO-8601 UTC"
    }

    MEMBER {
        string id PK "pattern member-[a-z0-9-]+"
        string name "1-80 chars, required"
        string team_ids "M:N via member_teams; REQUIRED key, may be empty"
        float capacity_hours_per_day "0 < h <= 24; default 8"
        string role "enum: manager, developer"
        string account_id FK "nullable; auth domain, outside this document"
        datetime created_at "ISO-8601 UTC"
        datetime updated_at "ISO-8601 UTC"
    }

    PROJECT {
        string id PK "pattern project-[a-z0-9-]+"
        string name "1-80 chars, required"
        string description "0-300 chars"
        string status "enum: active, planning, on_hold, completed"
        int progress "0-100, derived when linked tasks exist"
        datetime created_at "ISO-8601 UTC"
        datetime updated_at "ISO-8601 UTC"
    }

    STORY {
        string id PK "pattern story-[a-z0-9-]+"
        string name "1-80 chars, required"
        string description "0-300 chars"
        int progress "0-100, derived from linked tasks"
        datetime created_at "ISO-8601 UTC"
        datetime updated_at "ISO-8601 UTC"
    }

    LABEL {
        string id PK "pattern label-[a-z0-9-]+"
        string name "1-24 chars, unique case-insensitive"
        string color "hash plus 6 lowercase hex digits"
    }

    TASK {
        string id PK "pattern task-[a-z0-9-]+"
        string title "1-120 chars, required"
        string description "0-2000 chars"
        string assignee_id FK "nullable; Unassigned; delete member -> SET NULL"
        string project_id FK "required; delete project -> RESTRICT"
        string story_id FK "required; delete story -> RESTRICT"
        string parent_id FK "nullable sub-task tree; delete parent -> SET NULL"
        string status "enum: todo, in_progress, paused, done"
        string priority "enum: low, medium, high"
        date due_date "YYYY-MM-DD"
        string depends_on "self FK list; unique, no self-refs, acyclic"
        string label_ids "M:N; unique; delete label -> links cascade"
        datetime created_at "ISO-8601 UTC"
        datetime updated_at "ISO-8601 UTC"
        datetime status_changed_at "server-owned; when the status last changed"
        float estimated_effort_hours "0 < h; default 8"
    }

    TASK_COMMENT {
        string id PK "pattern comment-[a-z0-9-]+"
        string task_id FK "required; delete task -> CASCADE"
        string author_id FK "nullable; delete member -> SET NULL"
        string body "1-2000 chars"
        datetime created_at "ISO-8601 UTC"
        datetime updated_at "ISO-8601 UTC"
    }

    COMMENT_REACTION {
        string id PK "pattern reaction-[a-z0-9-]+"
        string comment_id FK "required; delete comment -> CASCADE"
        string author_id FK "required; delete member -> CASCADE"
        string emoji "one of six; unique per comment+author+emoji"
        datetime created_at "ISO-8601 UTC, service-stamped"
    }

    ACTIVITY_EVENT {
        string id PK
        string type "enum: task_*, project_*, story_*, team_*, member_*, system"
        string entity_type "enum: task, project, story, team, member; null for system"
        string entity_id FK "nullable soft reference"
        string entity_label "denormalized name at event time, 0-120 chars"
        string message "1-300 chars"
        datetime timestamp "ISO-8601 UTC"
    }

    WORKSPACE_DOCUMENT ||--|| WORKSPACE : "is the root block"
    WORKSPACE_DOCUMENT ||--o{ TEAM : contains
    WORKSPACE_DOCUMENT ||--o{ MEMBER : contains
    WORKSPACE_DOCUMENT ||--o{ PROJECT : contains
    WORKSPACE_DOCUMENT ||--o{ STORY : contains
    WORKSPACE_DOCUMENT ||--o{ LABEL : contains
    WORKSPACE_DOCUMENT ||--o{ TASK : contains
    WORKSPACE_DOCUMENT ||--o{ TASK_COMMENT : contains
    WORKSPACE_DOCUMENT ||--o{ COMMENT_REACTION : contains
    WORKSPACE_DOCUMENT ||--o{ ACTIVITY_EVENT : contains
    TEAM ||--o{ MEMBER : "membership (may be empty; delete team -> memberships cascade)"
    WORKSPACE |o--o| MEMBER : "assignee (manager-role only; nullable)"
    MEMBER ||--o{ TASK : "assignee (nullable; delete member -> SET NULL)"
    PROJECT ||--o{ TASK : "project_id required (delete -> RESTRICT)"
    STORY ||--o{ TASK : "story_id required (delete -> RESTRICT)"
    TASK ||--o{ TASK : "parent_id sub-task tree (nullable; delete -> SET NULL)"
    TASK }o--o{ TASK : "depends_on (edges on the dependent side; DAG)"
    LABEL }o--o{ TASK : "label_ids (delete label -> links cascade)"
    TASK ||--o{ TASK_COMMENT : "delete task -> comments cascade"
    MEMBER ||--o{ TASK_COMMENT : "author (nullable; delete member -> SET NULL)"
    TASK_COMMENT ||--o{ COMMENT_REACTION : "delete comment -> reactions cascade"
    MEMBER ||--o{ COMMENT_REACTION : "author (delete member -> reactions cascade)"
    PROJECT o|..o{ ACTIVITY_EVENT : "soft reference (entity_type = project)"
    TASK o|..o{ ACTIVITY_EVENT : "soft reference (entity_type = task)"
    STORY o|..o{ ACTIVITY_EVENT : "soft reference (entity_type = story)"
    TEAM o|..o{ ACTIVITY_EVENT : "soft reference (entity_type = team)"
    MEMBER o|..o{ ACTIVITY_EVENT : "soft reference (entity_type = member)"
```

Notes on the diagram:

- Solid lines are hard constraints enforced at import time (§3.2); dotted lines are soft references - `entity_id` may point at an already-deleted entity, which is exactly what `*_deleted` events need.
- **Two ownership chains with opposite delete semantics.** The *grouping* links (`task.project_id`, `task.story_id`) are REQUIRED with a RESTRICT guard - every task belongs to exactly one project and one story. The *responsibility* links (`task.assignee_id`, `task_comment.author_id`) are NULLABLE with SET NULL - deleting a person never destroys their work, it unassigns it. A member with no team is valid; a task with no assignee is valid.
- `TASK ||--o{ TASK` appears twice on purpose: the `parent_id` sub-task tree (single-parent, SET NULL on delete) and the `depends_on` DAG (edges stored on the dependent side, CASCADE on delete). They are independent relations.
- `MEMBER.team_ids` is M:N through the `member_teams` junction, which is why a team delete cascades the *memberships* and not the members.
- Cardinality is read per adjacent entity: e.g. `PROJECT ||--o{ TASK` means each task has exactly one owning project and each project owns zero or more tasks; `PROJECT o|..o{ ACTIVITY_EVENT` means each event references zero or one project and each project is referenced by zero or more events.

### 3.1 Entities and fields

Field names are the **wire** names (`snake_case`); the browser domain types are camelCase and the mapping lives in `src/lib/schema.ts` (§4.1).

| Entity | Field | Type / constraint | Notes |
|---|---|---|---|
| `WorkspaceDocument` | `schema_version` | string, `MAJOR.MINOR` | currently `"1.4"` |
| | `exported_at` | ISO-8601 UTC datetime | set on every export |
| | `workspace` | `Workspace` | **required** - the document is per-workspace |
| | `teams` / `members` / `projects` / `stories` / `labels` / `tasks` / `task_comments` / `comment_reactions` / `activities` | arrays | always present, `[]` when empty |
| `Workspace` | `id` | string, pattern `^workspace-[a-z0-9-]+$` | PK |
| | `name` | string, 1 - 80 | required |
| | `assignee_member_id` | string \| null | FK → Member.id; a **manager-role** Member of this workspace (app-enforced); null = nobody holds it |
| | `created_at` / `updated_at` | ISO-8601 UTC datetime | |
| `Team` | `id` | string, pattern `^team-[a-z0-9-]+$` | PK |
| | `name` | string, 1 - 80 | required |
| | `description` | string, 0 - 300 | |
| | `created_at` / `updated_at` | ISO-8601 UTC datetime | |
| `Member` | `id` | string, pattern `^member-[a-z0-9-]+$` | PK |
| | `name` | string, 1 - 80 | required |
| | `team_ids` | array of Team.id | **required key**, may be empty (M:N, D6); every entry must exist |
| | `capacity_hours_per_day` | float, `> 0`, `<= 24`, default `8` | the effective workday; the timeline scales an estimate by it and the unused-capacity metric sums it |
| | `role` | `"manager"` \| `"developer"` | **required**; per-workspace privilege (the ACL matrix, `docs/auth/DESIGN.md` §6) |
| | `account_id` | string \| null | FK → accounts.id (auth domain); null = cannot sign in. Pattern-checked by the service, never by the file validator |
| | `created_at` / `updated_at` | ISO-8601 UTC datetime | |
| `Project` | `id` | string, pattern `^project-[a-z0-9-]+$` | PK |
| | `name` | string, 1 - 80 | required |
| | `description` | string, 0 - 300 | |
| | `status` | enum: `active`, `planning`, `on_hold`, `completed` | |
| | `progress` | int, 0 - 100 | derived when the project has linked tasks |
| | `created_at` / `updated_at` | ISO-8601 UTC datetime | |
| `Story` | `id` | string, pattern `^story-[a-z0-9-]+$` | PK |
| | `name` | string, 1 - 80 | required |
| | `description` | string, 0 - 300 | |
| | `progress` | int, 0 - 100 | derived from linked tasks |
| | `created_at` / `updated_at` | ISO-8601 UTC datetime | |
| `Label` | `id` | string, pattern `^label-[a-z0-9-]+$` | PK |
| | `name` | string, 1 - 24 | **unique case-insensitive** (the DB enforces the same via `UNIQUE … COLLATE NOCASE`) |
| | `color` | string, pattern `^#[0-9a-f]{6}$` | lowercase hex |
| | - | *no timestamps* | deliberate: a label is never updated and the list is ordered alphabetically |

| `Task` | `id` | string, pattern `^task-[a-z0-9-]+$` | PK |
| | `title` | string, 1 - 120 | required |
| | `description` | string, 0 - 2000 | |
| | `assignee_id` | string \| null | **required key**, nullable - `null` is Unassigned (D5). FK → Member.id; ON DELETE SET NULL. Unassigned tasks are Manager-editable only (no one "is" the assignee, so the own-tasks rule never matches them) |
| | `project_id` | string | **required** FK → Project.id; RESTRICT guard |
| | `story_id` | string | **required** FK → Story.id; RESTRICT guard |
| | `parent_id` | string \| null | nullable self FK - the sub-task tree; no self-parent, acyclic at any depth; ON DELETE SET NULL (children orphan to the top level) |
| | `status` | enum: `todo`, `in_progress`, `paused`, `done` | |
| | `priority` | enum: `low`, `medium`, `high` | |
| | `due_date` | date, `YYYY-MM-DD` | local calendar date |
| | `depends_on` | array of Task.id, unique | no self-reference, no cycles (a DAG) |
| | `label_ids` | array of Label.id, unique | must reference an existing label |
| | `created_at` / `updated_at` | ISO-8601 UTC datetime | |
| | `status_changed_at` | ISO-8601 UTC datetime | **server-owned**: `= created_at` on creation, rewritten (to the service clock) exactly when the status changes, preserved otherwise. The client echoes it; the service never trusts the value it is sent |
| | `estimated_effort_hours` | float, `> 0`, `<= 100000`, default `8` | the planning estimate; workdays = hours ÷ the assignee's `capacity_hours_per_day` |
| `TaskComment` | `id` | string, pattern `^comment-[a-z0-9-]+$` | PK |
| | `task_id` | string | required FK → Task.id; ON DELETE CASCADE |
| | `author_id` | string \| null | FK → Member.id; ON DELETE SET NULL (the comment survives, rendered "Former member") |
| | `body` | string, 1 - 2000 | |
| | `created_at` / `updated_at` | ISO-8601 UTC datetime | |
| `CommentReaction` | `id` | string, pattern `^reaction-[a-z0-9-]+$` | PK |
| | `comment_id` | string | required FK → TaskComment.id; ON DELETE CASCADE |
| | `author_id` | string | required FK → Member.id; ON DELETE CASCADE |
| | `emoji` | one of the six-emoji allowlist | **at most one per (comment, author, emoji)** - the UI toggles instead of stacking |
| | `created_at` | ISO-8601 UTC datetime | service-stamped (a toggle has no meaningful client timestamp) |
| `ActivityEvent` | `id` | string | PK |
| | `type` | enum: `{task,project,story,team,member}_{created,updated,deleted}` + `task_status_changed` + `task_commented` + `system` | |
| | `entity_type` | enum: `task` \| `project` \| `story` \| `team` \| `member` \| null | null **only** for `system` |
| | `entity_id` | string \| null | must carry `entity_type`'s id prefix; nullable (the entity is already deleted) |
| | `entity_label` | string, 0 - 120 \| null | denormalized name at event time |
| | `message` | string, 1 - 300 | human-readable |
| | `timestamp` | ISO-8601 UTC datetime | |

The feed is a **capped historical log** (the service keeps the most recent N events; `backend/config.yaml` → `activity.max_events`). That cap is why invariant 5 tolerates a reference to a deleted entity: a `*_deleted` tombstone is always newer than the events it tombstones, so the cap cannot evict the tombstone while keeping them.

### 3.2 Invariants (enforced by the document-level `model_validator`)

`WorkspaceDocument._check_integrity` runs after every import; **every failure names the offending path** (e.g. `tasks[3].depends_on[1]`).

1. **PK uniqueness** per collection (teams, members, projects, stories, labels, tasks, task_comments, comment_reactions, activities). Label **names** are unique case-insensitively.
2. **FK integrity**: every `task.project_id` and `task.story_id` exists; every `task.assignee_id`, `member.team_ids[*]`, `workspace.assignee_member_id`, `task.parent_id`, `task.depends_on[*]`, `task.label_ids[*]`, `task_comment.task_id`, `task_comment.author_id`, `comment_reaction.comment_id` and `comment_reaction.author_id` exists (where nullable, null is allowed); every `member.account_id` is checked by the **service** (accounts are auth domain, outside the document).
3. **Self-reference**: `task.id ∉ task.depends_on` and `task.id != task.parent_id`.
4. **Acyclicity**: the dependency graph is a DAG (DFS, three-colour); the sub-task tree is acyclic at any depth (walking up the parent links can never reach the task's own id).
5. **Activity reference consistency**: `entity_id` non-null ⇒ the id exists in the collection matching `entity_type`, **or** the feed retains a `*_deleted` tombstone for it; `entity_type` null only for `system` events (and required for every other type); `entity_id` must carry `entity_type`'s id prefix.
6. **Id prefix discipline**: the prefix identifies the entity type (`team_`, `member_`, `project_`, `story_`, `label_`, `task_`, `comment_`, `reaction_`, `workspace_`), so a mismatched reference is caught without extra bookkeeping.
7. **Reaction uniqueness**: at most one row per (comment, author, emoji) - `UNIQUE (comment_id, author_id, emoji)` in the DDL as well.
8. **Delete guards (application-enforced RESTRICT)**: a project or a story with tasks cannot be deleted. This keeps the required references of invariant 2 from dangling at runtime, not just at import time. The *responsibility* links are the opposite - SET NULL, so deleting a person never blocks (see §3.3).

### 3.3 Delete semantics

The delete endpoints mirror the browser app exactly (flagged #2, §2.6):

| Deleted | Task | Comment | Reaction | Memberships |
|---|---|---|---|---|
| **Member** | `assignee_id → NULL` (Unassigned) | `author_id → NULL` ("Former member") | cascade | memberships cascade |
| **Project** | RESTRICT (blocked while tasks exist) | - | - | - |
| **Story** | RESTRICT (blocked while tasks exist) | - | - | - |
| **Task** | cascade its sub-tasks (`parent_id → NULL`), its comments, and its id from every `depends_on` / `label_ids` list | cascade | cascade | - |
| **Team** | - | - | - | memberships cascade; members survive |
| **Label** | `label_ids` links cascade | - | - | - |

Dependency semantics: a task may not move to `done` until every id in `depends_on` is `done`.

### 3.4 Import: version gate and the migration chain

`import_workspace(text)` is all-or-nothing - a version gate, the ordered migrations, then full validation. There is **no salvage mode**: a file violating any invariant is rejected whole with per-path errors. (The browser's localStorage keeps its own lenient recovery for *locally* corrupt data; that is a different boundary.)

The chain in `schema/models.py` (`_MIGRATIONS`) and the browser's `src/lib/schema.ts` must agree - a migrated file re-exports byte-identically under both:

| From | To | What changes |
|---|---|---|
| `0.1` | `1.0` | projects gain `created_at` (from `updated_at`); tasks gain `depends_on: []` |
| `1.0` | `1.1` | `labels`, `task_comments`, `comment_reactions`; tasks gain `label_ids: []`, `parent_id: null`, `status_changed_at` (from `updated_at`) |
| `1.1` | `1.2` | `project_id` / `story_id` become **required** - nulls land in the default `project-backlog` / `story-backlog`, created deterministically if absent |
| `1.2` | `1.3` | `estimated_effort_hours` and the person's `capacity_hours_per_day`, both backfilled to the 8h default |
| `1.3` | `1.4` | the Member cutover: `owners → members`, `owner-* → member-*` ids, `team_id → team_ids [team_id]`, `tasks.owner_id → assignee_id`, reactions' `owner_id → author_id`, `owner_*` activity types → `member_*`, plus the `workspace` block |

`_migrate_1_3` is deliberately **tolerant in both directions**: the chain may run on a document whose version stamp trails its shape, and a **malformed** old file must stay malformed - missing keys are never invented (validation rejects them, exactly as the pre-1.3 rules did; `reject_missing_owner.json` pins that agreement). Prose `message` strings in the activity feed are history and are never rewritten; only ids, types and keys are.

Files stamped **`2.x`** are rejected (no migration path); `0.0` - `1.4` are accepted. The browser parser accepts the same range and migrates with `migrate13()`, so an old export still imports and re-exports canonically.

## 4. JSON serialization contract (what makes files unambiguous)

1. **Shape**: exactly the `WorkspaceDocument` object - no wrapper, no alternate shapes. `extra="forbid"` on every model: unknown keys are a validation error. Every model is `frozen=True` (values are immutable).
2. **Completeness**: every field is always serialized (no omission of "empty" values). Absence is expressed explicitly: `null` for an absent reference, `[]` for an empty list. A required-nullable key (`assignee_id`, `team_ids`) is **never defaulted** - a file missing the key is rejected, not repaired.
3. **Encodings**:
   - Timestamps: ISO-8601, UTC, second precision, `Z` suffix (`2026-11-18T22:05:00Z`). Naive datetimes and non-UTC offsets are rejected at import time.
   - Dates: `YYYY-MM-DD`.
   - UTF-8, LF line endings, 2-space indent, exactly one trailing newline.
4. **Field order**: declaration order of the models, fixed - exported files are stable and diff-friendly. The browser's canonical field order matches `schema.ts` byte-for-byte.
5. **Numbers**: whole-valued floats are emitted as **integers** (`8.0 → 8`) so the canonical bytes match the browser's `JSON.stringify`; the wire types the hour fields as plain numbers and `8.0` is the same value as `8`.
6. **Determinism**: `export(export(x)) == export(x)` (idempotent round-trip); arrays keep document order (no re-sorting on export).
7. **Versioning**: `schema_version` is `MAJOR.MINOR`. A reader accepts the same `MAJOR`; each `MINOR` bump ships an explicit, tested migration (§3.4), applied in version order before validation. Bumping `MAJOR` breaks import unless a documented converter runs.

### 4.1 Wire vs. domain naming (decided - was open decision #1)

The **wire is `snake_case`**; the browser's domain types are camelCase, mapped explicitly in `src/lib/schema.ts` (`snakeToCamel` / `camelToSnake`, applied per collection with a field whitelist). The wire names are fixed by `workspace.schema.json` and never re-decided. The service stores and returns snake_case; the store's `useSyncExternalStore` snapshot is camelCase.

## 5. Reference implementation

`schema/models.py` is the implementation - **read it, not a copy here.** The shape it defines:

```python
SCHEMA_VERSION = "1.4"

class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    # + a validator rejecting naive / non-UTC timestamps and a serializer
    #   emitting second-precision UTC with a Z suffix

class Team(StrictModel): ...          # id, name, description, created_at, updated_at
class Member(StrictModel): ...        # + team_ids, capacity_hours_per_day, role, account_id
class Workspace(StrictModel): ...     # id, name, assignee_member_id, created_at, updated_at
class Project(StrictModel): ...       # + status, progress
class Story(StrictModel): ...         # + progress
class Label(StrictModel): ...         # id, name, color  (no timestamps)
class Task(StrictModel): ...          # + assignee_id, project_id, story_id, parent_id,
                                      #   status, priority, due_date, depends_on, label_ids,
                                      #   status_changed_at, estimated_effort_hours
class TaskComment(StrictModel): ...   # id, task_id, author_id, body, created_at, updated_at
class CommentReaction(StrictModel): ...  # id, comment_id, author_id, emoji, created_at
class ActivityEvent(StrictModel): ... # id, type, entity_type, entity_id, entity_label,
                                      #   message, timestamp

class WorkspaceDocument(StrictModel):
    schema_version: str               # pattern ^\d+\.\d+$
    exported_at: datetime
    workspace: Workspace
    teams / members / projects / stories / labels / tasks /
    task_comments / comment_reactions / activities: list[...]

    @model_validator(mode="after")
    def _check_integrity(self) -> "WorkspaceDocument": ...   # §3.2, per-path errors

    def export_json(self) -> str: ...   # §4: fixed order, 2-space indent, one trailing LF

def import_workspace(text: str) -> WorkspaceDocument:
    ...   # §3.4: version gate → ordered migrations → model_validate
```

`ReactionEmoji` is a `Literal` of the six allowlisted emojis, so an off-allowlist reaction is a validation error rather than a client-side filter.

## 6. CLI and tooling

```
python3 -m schema validate  FILE     # strict; exit 0/1, per-path errors
python3 -m schema roundtrip FILE     # import → export → compare bytes
python3 -m schema print-schema       # emit workspace.schema.json
```

No dependencies beyond the already-installed `pydantic`.

## 7. Test strategy - shared fixtures, two runtimes

`schema/fixtures/` is the single source of truth for accept/reject **behavior**. Every fixture is exercised by **both** runtimes, and they must agree on the verdict:

- **Python** - `schema.tests` (`python3 -m schema.tests`):
  - **Round-trip**: every `valid_*.json` imports and re-exports byte-identically.
  - **Migration**: each `migrate_*.json` converts to the current version and validates; a migrated file re-exports canonically.
  - **Reject**: every `reject_*.json` is rejected whole, with the expected offending path named.
- **TypeScript** - `src/lib/__tests__/schema.test.ts` (vitest): the same fixtures, read from `schema/fixtures/`, against `src/lib/schema.ts`.

Current coverage (37 fixtures):

| Class | Fixtures |
|---|---|
| `valid_*` (6) | `valid_full`, `valid_empty`, `valid_v11`, `valid_v12`, `valid_v13`, `valid_deleted_story_feed` (the tombstone case of invariant 5) |
| `migrate_*` (1) | `migrate_0_1` (the whole chain end to end) |
| `reject_*` (30) | duplicate PK · duplicate label name · duplicate dependency · duplicate reaction · dangling `{project,story,owner,assignee,team,comment,reaction,label}_*` · dangling story activity · missing key · missing owner · missing workspace · missing task project · null task story · unknown team · extra key · bad enum · bad role · bad date · bad timestamp · bad capacity · bad capacity high · bad effort · progress 101 · self dependency · cycle · wrong version major |

Cross-validator agreement is the point: a rule that only one runtime enforces is a bug, not a feature.

## 8. Decisions (all resolved; the record is kept because the reasoning constrains the code)

| # | Decision | Outcome |
|---|---|---|
| 1 | Wire naming: snake_case + TS mapping vs. camelCase via Pydantic aliases | **snake_case on the wire**, explicit `snakeToCamel` / `camelToSnake` in `src/lib/schema.ts` (§4.1) |
| 2 | `entity_id` nullability for `*_deleted` events | **always present** when the entity existed at event time; nullability is the tombstone case, covered by `valid_deleted_story_feed.json` |
| 3 | Cap exported activities vs. full history | The **service caps** the feed (`activity.max_events`); the document carries what the service has. The invariant tolerates a reference to a tombstoned entity |
| 4 | Member identity fields | name + optional `account_id` + `role` + `capacity_hours_per_day`. **Email is not a member field** - it lives on the auth-domain account only (`docs/auth/DESIGN.md` §2), so a member without a login is valid |
| 5 | Story lifecycle | **pure thematic grouping** - derived progress only, no `status` |
| 6 | Multi-story membership | **single required `story_id`**, consistent with `project_id` (both became required in 1.2; M:N stays out of scope) |
| 7 | Task assignee (`docs/auth/DESIGN.md` D5) | **nullable** `assignee_id`; Unassigned is a first-class state and Manager-editable only |
| 8 | Team membership (D6) | **M:N** through `member_teams`; a member with no team is valid |
| 9 | The workspace document (D7) | **per-workspace**: a `workspace` root block; every tenant table carries `workspace_id` |
| 10 | Project/story deletion | **RESTRICT** while tasks exist (a task belongs to exactly one project and one story) - flagged #2, settled |
| 11 | Member deletion | **SET NULL** on tasks and comment authors, cascade on reactions and memberships - deleting a person never destroys their work |

## 9. Initial data and the database

There is **no seed-data concept**. `backend/migrations/versions/` records the schema (0001) and the *initial* workspace (0002 - and, since 0013, the auth and member accounts) and nothing else. Runtime board changes are plain DML through the REST API; the activity feed is the change log and the database file is the source of truth for the current state. A new data migration is only for a deliberate re-baseline of the initial workspace.

Never hand-edit the live database. When the recorded initial data changes, keep the workspace-state assertions in `e2e/e2e.js` in sync (done/open counts).

## 10. Relational (SQLite) mapping

The same model has a relational projection (`backend/migrations/versions/0001_*` plus the additive auth/tenancy migrations); the design decisions and rationale live in **`docs/DB_DESIGN.md`**. Column names are `snake_case` (matching the wire keys).

| Wire entity | SQLite table | Primary key | Foreign keys (ON DELETE) |
|---|---|---|---|
| `Workspace` | `workspaces` | `id` | - |
| `Team` | `teams` | `id` | `workspace_id` → workspaces (CASCADE) |
| `Member` | `members` | `id` | `workspace_id` → workspaces (CASCADE); `account_id` → accounts (SET NULL) |
| *(member Teams)* | `member_teams` | `(member_id, team_id)` | both → the owning tables (CASCADE) |
| `Project` | `projects` | `id` | `workspace_id` → workspaces (CASCADE) |
| `Story` | `stories` | `id` | `workspace_id` → workspaces (CASCADE) |
| `Label` | `labels` | `id` | `workspace_id` → workspaces (CASCADE) |
| `Task` | `tasks` | `id` | `workspace_id` → workspaces (CASCADE); `assignee_id` → members (SET NULL); `project_id` / `story_id` → projects / stories (RESTRICT, required); `parent_id` → tasks (SET NULL) |
| `Task.depends_on` | `task_dependencies` | `(task_id, depends_on_id)` | both → tasks (CASCADE) |
| `Task.label_ids` | `task_labels` | `(task_id, label_id)` | both → tasks / labels (CASCADE) |
| `TaskComment` | `task_comments` | `id` | `task_id` → tasks (CASCADE); `author_id` → members (SET NULL) |
| `CommentReaction` | `comment_reactions` | `id` | `comment_id` → task_comments (CASCADE); `author_id` → members (CASCADE) |
| `ActivityEvent` | `activities` | `id` | none (denormalized refs survive deletion) |
| *(auth domain)* | `accounts`, `sessions`, `password_reset_otps`, `audit_events` | `id` | see `docs/auth/DESIGN.md` - **outside** the workspace document, never exported |

Notes:

- Every enum, range, and length from §3.1 is a `CHECK` constraint in the DDL; label names are `UNIQUE … COLLATE NOCASE`; reactions are `UNIQUE (comment_id, author_id, emoji)`.
- `task.due_date` is a `CHECK`-validated `YYYY-MM-DD` (shape **and** a real calendar date, NULL-safe). The dependency graph's acyclicity is enforced by a `CHECK` (no self-loop) plus a cycle-detection trigger.
- The DDL does **not** re-state the id charset or the ISO-8601 UTC timestamp rules (SQLite cannot express them exactly), nor the manager-role invariant of `workspace.assignee_member_id` (SQLite cannot express a cross-table `CHECK`). The service's Pydantic wire models enforce all three on every write, so no wire invariant is weakened.
- Verified by `python3 tests/test_sqlite_schema.py`: every FK, every CHECK, the acyclicity trigger, the reaction uniqueness, and the ON DELETE semantics.

## 11. Related documents

- **`docs/auth/DESIGN.md`** - accounts, sessions, the password-reset OTP, the per-workspace Member, the role/ACL matrix, and the `workspace` block
- **`docs/auth/TERMINOLOGY.md`** - the canonical vocabulary (Member / Assignee, and why "Owner" is deprecated)
- **`docs/auth/AUDIT.md`** - the append-only audit log (outside this document)
- **`docs/DB_DESIGN.md`** - the relational projection and its rationale
