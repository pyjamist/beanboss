"""BeanBoss workspace schema - the single source of truth for the file format.

Implements docs/DATA_MODEL_DESIGN.md:
- §3.1 field constraints (id patterns, lengths, enums, ranges)
- §3.2 document-level invariants (PK uniqueness, FK integrity, dependency DAG,
  activity reference consistency, id-prefix discipline)
- §4 serialization contract (snake_case keys, ISO-8601 UTC `Z` timestamps at
  second precision, fixed field order, 2-space indent, one trailing newline)

Wire v1.4 (User Login epic, docs/auth/DESIGN.md §3): the document is
per-workspace (`workspace` block), people are `members` (the Owner entity is
fully deprecated), tasks carry an optional `assignee_id`, and the import
chain migrates v1.0-v1.3 files forward via `_migrate_1_3`.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone
from enum import Enum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator, model_validator

SCHEMA_VERSION = "1.4"


class TaskStatus(str, Enum):
    TODO = "todo"
    IN_PROGRESS = "in_progress"
    PAUSED = "paused"
    DONE = "done"


class TaskPriority(str, Enum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


class ProjectStatus(str, Enum):
    ACTIVE = "active"
    PLANNING = "planning"
    ON_HOLD = "on_hold"
    COMPLETED = "completed"


class ActivityType(str, Enum):
    TASK_CREATED = "task_created"
    TASK_UPDATED = "task_updated"
    TASK_STATUS_CHANGED = "task_status_changed"
    TASK_DELETED = "task_deleted"
    TASK_COMMENTED = "task_commented"
    PROJECT_CREATED = "project_created"
    PROJECT_UPDATED = "project_updated"
    PROJECT_DELETED = "project_deleted"
    STORY_CREATED = "story_created"
    STORY_UPDATED = "story_updated"
    STORY_DELETED = "story_deleted"
    TEAM_CREATED = "team_created"
    TEAM_UPDATED = "team_updated"
    TEAM_DELETED = "team_deleted"
    MEMBER_CREATED = "member_created"
    MEMBER_UPDATED = "member_updated"
    MEMBER_DELETED = "member_deleted"
    SYSTEM = "system"


class EntityType(str, Enum):
    TASK = "task"
    PROJECT = "project"
    STORY = "story"
    TEAM = "team"
    MEMBER = "member"


class StrictModel(BaseModel):
    """Base for all wire models: unknown keys are errors, values are immutable."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    @field_validator("*")
    @classmethod
    def _require_utc_timestamps(cls, value: object) -> object:
        # §4.3: every timestamp is ISO-8601 UTC with a Z suffix. Naive datetimes
        # and non-UTC offsets are rejected at import time.
        if isinstance(value, datetime):
            if value.tzinfo is None or value.utcoffset() != timedelta(0):
                raise ValueError("timestamp must be ISO-8601 UTC with a Z suffix")
        return value

    @field_serializer("*")
    def _serialize_utc(self, value: object) -> object:
        # §4.3: emit second-precision UTC with a Z suffix on export.
        if isinstance(value, datetime):
            return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        return value


class Team(StrictModel):
    id: str = Field(pattern=r"^team-[a-z0-9-]+$")
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    created_at: datetime
    updated_at: datetime


class Member(StrictModel):
    """A person IN the workspace (wire v1.4; the Owner entity is fully
    deprecated - docs/auth/TERMINOLOGY.md). Field order is the canonical
    export order (matches src/lib/schema.ts byte-for-byte)."""

    id: str = Field(pattern=r"^member-[a-z0-9-]+$")
    name: str = Field(min_length=1, max_length=80)
    # Many-to-many team membership (wire v1.4, D6): a REQUIRED key that may be
    # empty; every entry is validated against known teams (_check_integrity,
    # the depends_on pattern). A Member in no team is fully valid.
    team_ids: list[str]
    # Effective working hours per day (wire v1.3): the person's planning
    # capacity, consumed by the timeline's estimated-duration bars and the
    # dashboard's unused-capacity metric. Optional in payloads so pre-v1.3
    # clients keep working; the server fills the 8h default (one workday) on
    # creation, and migration 0011 backfilled every existing row to 8.
    capacity_hours_per_day: float = Field(default=8.0, gt=0, le=24)
    # Per-workspace role (wire v1.4): the privilege level - "manager" or
    # "developer" (docs/auth/DESIGN.md §6). Required: legacy people migrated
    # by 0013 / _migrate_1_3 default to the safe "developer".
    role: Literal["manager", "developer"]
    # The linked login account (auth domain). Accounts live OUTSIDE the
    # workspace document (they are not exportable data), so this is a plain
    # nullable reference - pattern-checked by the service, never by the file
    # validator. Nullable: a Member without an account cannot log in.
    account_id: str | None
    created_at: datetime
    updated_at: datetime


class Workspace(StrictModel):
    """The workspace root block (wire v1.4): the document is per-workspace
    (a common SaaS export convention). Field order is the canonical export
    order (matches src/lib/schema.ts byte-for-byte)."""

    id: str = Field(pattern=r"^workspace-[a-z0-9-]+$")
    name: str = Field(min_length=1, max_length=80)
    # The workspace-level responsibility: a manager-role Member OF THIS
    # workspace, or null (nobody holds it yet). The manager-role invariant is
    # app-enforced server-side - SQLite cannot express cross-table CHECKs and
    # the file validator has no role context beyond this document.
    assignee_member_id: str | None
    created_at: datetime
    updated_at: datetime


class Project(StrictModel):
    id: str = Field(pattern=r"^project-[a-z0-9-]+$")
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    status: ProjectStatus
    progress: int = Field(ge=0, le=100)
    created_at: datetime
    updated_at: datetime


class Story(StrictModel):
    id: str = Field(pattern=r"^story-[a-z0-9-]+$")
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    progress: int = Field(ge=0, le=100)
    created_at: datetime
    updated_at: datetime


class Label(StrictModel):
    """Lightweight task tag (wire v1.1). Deliberately timestamp-free: the
    list is ordered alphabetically (the modern-app picker) and a label is
    never updated - create-on-the-fly, delete cascades the task links."""

    id: str = Field(pattern=r"^label-[a-z0-9-]+$")
    name: str = Field(min_length=1, max_length=24)
    color: str = Field(pattern=r"^#[0-9a-f]{6}$")


class Task(StrictModel):
    id: str = Field(pattern=r"^task-[a-z0-9-]+$")
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    # Assignee (wire v1.4, D5): the Member this task is assigned to, or null
    # (Unassigned). A REQUIRED key that may be null - every v1.4 document
    # carries it explicitly (extra="forbid" discipline), so a malformed file
    # missing the key is rejected, not defaulted. Reference integrity (member-
    # prefix, existence) is checked in _check_integrity; Unassigned tasks are
    # Manager-editable only (docs/auth/DESIGN.md §6).
    assignee_id: str | None
    # Required FK -> Project.id (wire v1.2): every task belongs to exactly
    # one project; delete guard RESTRICT. The default "Backlog" project is
    # the fallback (migration 0009 / the 1.1->1.2 document migration
    # backfilled the legacy nulls).
    project_id: str
    # Required FK -> Story.id (wire v1.2); delete guard RESTRICT. The
    # default "Backlog" story is the fallback.
    story_id: str
    # Nullable self FK -> Task.id (wire v1.1): this task's parent. Forms a
    # single-parent tree that is self-parent-free and acyclic at any depth
    # (checked in _check_integrity). ON DELETE SET NULL is enforced in the
    # repository layer (deleting a parent orphans its children to top level).
    parent_id: str | None = None
    status: TaskStatus
    priority: TaskPriority
    due_date: date
    # Self FK list: unique, no self-reference, acyclic (§3.2.3-4).
    depends_on: list[str] = Field(default_factory=list)
    # Label ids (wire v1.1): unique, must reference an existing label.
    label_ids: list[str] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    # When the task last entered its current status (wire v1.1). Server-owned:
    # = created_at on creation; the service rewrites it (to the service clock)
    # exactly when the status changed and preserves it otherwise - the client
    # echoes the field but the service never trusts the value it sends.
    status_changed_at: datetime
    # Estimated effort in hours (wire v1.3): the planning estimate the
    # timeline's hollow duration bar scales from (workdays = hours / the
    # member's capacity_hours_per_day). Optional in payloads so pre-v1.3
    # clients keep working; the server fills the 8h default (one workday) on
    # creation, and migration 0011 backfilled every existing row to 8.
    estimated_effort_hours: float = Field(default=8.0, gt=0, le=100000)


class ActivityEvent(StrictModel):
    id: str = Field(min_length=1)
    type: ActivityType
    entity_type: EntityType | None = None
    entity_id: str | None = None
    entity_label: str | None = Field(default=None, max_length=120)
    message: str = Field(min_length=1, max_length=300)
    timestamp: datetime


# The reaction allowlist (wire v1.1): the UI renders one toggle per emoji.
REACTION_EMOJIS: tuple[str, ...] = ("\U0001F44D", "\U0001F44E", "❤️", "\U0001F389", "😄", "😮")


class TaskComment(StrictModel):
    """A discussion comment on a task (wire v1.1). ``author_id`` is
    nullable: deleting the member keeps the comment (rendered as
    "Former member"); deleting the task cascades its comments."""

    id: str = Field(pattern=r"^comment-[a-z0-9-]+$")
    task_id: str
    author_id: str | None = None
    body: str = Field(min_length=1, max_length=2000)
    created_at: datetime
    updated_at: datetime


class CommentReaction(StrictModel):
    """One member's reaction to a comment (wire v1.1; the author column was
    renamed from owner_id in v1.4 - the "owner" concept is fully deprecated).
    At most one per (comment, author, emoji) - checked in _check_integrity
    and UNIQUE in the database - so the UI toggles instead of stacking."""

    id: str = Field(pattern=r"^reaction-[a-z0-9-]+$")
    comment_id: str
    author_id: str
    emoji: Literal["\U0001F44D", "\U0001F44E", "❤️", "\U0001F389", "😄", "😮"]
    created_at: datetime


_ENTITY_COLLECTIONS: dict[str, str] = {
    "task": "tasks",
    "project": "projects",
    "story": "stories",
    "team": "teams",
    "member": "members",
}


class WorkspaceDocument(StrictModel):
    """Root object of a workspace file (the only shape; §4.1). Wire v1.4: the
    document is PER-WORKSPACE - the ``workspace`` block identifies it and the
    people collection is ``members``. Field order is the canonical export
    order (matches src/lib/schema.ts byte-for-byte)."""

    schema_version: str = Field(pattern=r"^\d+\.\d+$")
    exported_at: datetime
    workspace: Workspace
    teams: list[Team] = Field(default_factory=list)
    members: list[Member] = Field(default_factory=list)
    projects: list[Project] = Field(default_factory=list)
    stories: list[Story] = Field(default_factory=list)
    labels: list[Label] = Field(default_factory=list)
    tasks: list[Task] = Field(default_factory=list)
    task_comments: list[TaskComment] = Field(default_factory=list)
    comment_reactions: list[CommentReaction] = Field(default_factory=list)
    activities: list[ActivityEvent] = Field(default_factory=list)

    @model_validator(mode="after")
    def _check_integrity(self) -> "WorkspaceDocument":
        """§3.2 invariants; every failure names the offending path."""
        errors: list[str] = []

        def check_unique(prefix: str, items: list) -> None:
            seen: set[str] = set()
            for i, item in enumerate(items):
                if item.id in seen:
                    errors.append(f"{prefix}[{i}].id duplicate primary key '{item.id}'")
                seen.add(item.id)

        check_unique("teams", self.teams)
        check_unique("members", self.members)
        check_unique("projects", self.projects)
        check_unique("stories", self.stories)
        check_unique("labels", self.labels)
        check_unique("tasks", self.tasks)
        check_unique("activities", self.activities)

        team_ids = {t.id for t in self.teams}
        project_ids = {p.id for p in self.projects}
        story_ids = {s.id for s in self.stories}
        member_ids = {m.id for m in self.members}
        task_ids = {t.id for t in self.tasks}
        label_ids = {l.id for l in self.labels}

        # Label names are unique case-insensitively (the DB enforces the same
        # via UNIQUE ... COLLATE NOCASE).
        label_names: set[str] = set()
        for i, label in enumerate(self.labels):
            lowered = label.name.lower()
            if lowered in label_names:
                errors.append(f"labels[{i}].name duplicate label name '{label.name}' (case-insensitive)")
            label_names.add(lowered)

        def check_ref(path: str, prefix: str, ref: str | None, collection: set[str], required: bool) -> None:
            if ref is None:
                if required:
                    errors.append(f"{path} is required")
                return
            if not ref.startswith(prefix + "-"):
                errors.append(f"{path} '{ref}' does not carry the {prefix}- id prefix")
                return
            if ref not in collection:
                errors.append(f"{path} dangling reference '{ref}'")

        # Members (wire v1.4): every team_ids entry must exist (many-to-many,
        # D6). account_id references the auth-domain accounts table - the
        # service checks it; the file validator only sees the document.
        for i, member in enumerate(self.members):
            for j, tid in enumerate(member.team_ids):
                check_ref(f"members[{i}].team_ids[{j}]", "team", tid, team_ids, required=True)
        # The workspace assignee must reference a member of this document
        # (the manager-role invariant is app-enforced server-side, §6).
        check_ref(
            "workspace.assignee_member_id",
            "member",
            self.workspace.assignee_member_id,
            member_ids,
            required=False,
        )
        for i, task in enumerate(self.tasks):
            # The assignee is OPTIONAL (D5): null (Unassigned) skips the
            # reference check; a dangling member id is rejected.
            check_ref(f"tasks[{i}].assignee_id", "member", task.assignee_id, member_ids, required=False)
            check_ref(f"tasks[{i}].project_id", "project", task.project_id, project_ids, required=True)
            check_ref(f"tasks[{i}].story_id", "story", task.story_id, story_ids, required=True)
            check_ref(f"tasks[{i}].parent_id", "task", task.parent_id, task_ids, required=False)
            deps_seen: set[str] = set()
            for j, dep in enumerate(task.depends_on):
                path = f"tasks[{i}].depends_on[{j}]"
                if dep == task.id:
                    errors.append(f"{path} self-dependency is not allowed")
                elif dep in deps_seen:
                    errors.append(f"{path} duplicate dependency id '{dep}'")
                else:
                    deps_seen.add(dep)
                    check_ref(path, "task", dep, task_ids, required=True)
            labels_seen: set[str] = set()
            for j, lid in enumerate(task.label_ids):
                path = f"tasks[{i}].label_ids[{j}]"
                if lid in labels_seen:
                    errors.append(f"{path} duplicate label id '{lid}'")
                else:
                    labels_seen.add(lid)
                    check_ref(path, "label", lid, label_ids, required=True)

        # §3.2.4 acyclicity (DFS over edges whose targets exist).
        adjacency = {
            task.id: [dep for dep in task.depends_on if dep in task_ids and dep != task.id]
            for task in self.tasks
        }
        WHITE, GRAY, BLACK = 0, 1, 2
        color = {task_id: WHITE for task_id in adjacency}

        def visit(node: str, path: list[str]) -> bool:
            color[node] = GRAY
            path.append(node)
            for nxt in adjacency[node]:
                if color[nxt] == GRAY:
                    cycle = path[path.index(nxt):] + [nxt]
                    errors.append("dependency cycle: " + " -> ".join(cycle))
                    path.pop()
                    return True
                if color[nxt] == WHITE and visit(nxt, path):
                    path.pop()
                    return True
            path.pop()
            color[node] = BLACK
            return False

        for task_id in adjacency:
            if color[task_id] == WHITE:
                visit(task_id, [])

        # Sub-task tree (wire v1.1): a single parent per task, no self-parent,
        # acyclic at any depth. A cycle is created exactly when the task is
        # reachable by walking up the parent links from its proposed parent.
        parent_of = {t.id: t.parent_id for t in self.tasks if t.parent_id is not None}
        for i, task in enumerate(self.tasks):
            pid = task.parent_id
            if pid is None:
                continue
            if pid == task.id:
                errors.append(f"tasks[{i}].parent_id self-parent is not allowed")
                continue
            cur = pid
            seen: set[str] = set()
            while cur is not None and cur not in seen:
                if cur == task.id:
                    errors.append(f"parent cycle: {task.id} is its own descendant via {pid}")
                    break
                seen.add(cur)
                cur = parent_of.get(cur)

        # Comments + reactions (wire v1.1; v1.4 renames the reaction's
        # owner_id to author_id): FK integrity and the one-per-(comment,
        # author, emoji) reaction rule.
        check_unique("task_comments", self.task_comments)
        check_unique("comment_reactions", self.comment_reactions)
        comment_ids = {c.id for c in self.task_comments}
        for i, comment in enumerate(self.task_comments):
            path = f"task_comments[{i}]"
            check_ref(f"{path}.task_id", "task", comment.task_id, task_ids, required=True)
            if comment.author_id is not None:
                check_ref(f"{path}.author_id", "member", comment.author_id, member_ids, required=True)
        reaction_keys: set[tuple[str, str, str]] = set()
        for i, reaction in enumerate(self.comment_reactions):
            path = f"comment_reactions[{i}]"
            check_ref(f"{path}.comment_id", "comment", reaction.comment_id, comment_ids, required=True)
            check_ref(f"{path}.author_id", "member", reaction.author_id, member_ids, required=True)
            key = (reaction.comment_id, reaction.author_id, reaction.emoji)
            if key in reaction_keys:
                errors.append(f"{path} duplicate reaction (comment, author, emoji) {key}")
            else:
                reaction_keys.add(key)

        # §3.2.5 activity reference consistency. The feed is a capped
        # historical log: create/update events for an entity legitimately
        # outlive the entity once it is deleted, so a reference is valid
        # when the entity exists OR the feed retains a *_deleted tombstone
        # for it (a deletion is always newer than the events it
        # tombstones, so the cap cannot evict the tombstone while keeping
        # them).
        tombstoned = {
            e.entity_id
            for e in self.activities
            if e.type.value.endswith("_deleted") and e.entity_id is not None
        }
        for i, event in enumerate(self.activities):
            if event.type == ActivityType.SYSTEM:
                if event.entity_type is not None:
                    errors.append(f"activities[{i}].entity_type must be null for system events")
                continue
            if event.entity_type is None:
                errors.append(f"activities[{i}].entity_type is required for {event.type.value} events")
                continue
            ids = {
                item.id for item in getattr(self, _ENTITY_COLLECTIONS[event.entity_type.value])
            }
            if event.entity_id is not None:
                if not event.entity_id.startswith(event.entity_type.value + "-"):
                    errors.append(
                        f"activities[{i}].entity_id '{event.entity_id}' does not carry the "
                        f"{event.entity_type.value}- id prefix"
                    )
                elif event.entity_id not in ids and event.entity_id not in tombstoned:
                    errors.append(f"activities[{i}].entity_id dangling reference '{event.entity_id}'")

        if errors:
            raise ValueError("\n".join(errors))
        return self

    def export_json(self) -> str:
        """§4 canonical export: fixed field order, 2-space indent, one trailing
        LF. Whole-valued floats are emitted as integers (16.0 -> 16) so the
        canonical bytes match the browser's JSON.stringify serialization -
        the wire schema types the hour fields as plain numbers, and a float
        8.0 is the same value as 8."""
        import json

        def _whole(value):
            if isinstance(value, float):
                return int(value) if value.is_integer() else value
            if isinstance(value, list):
                return [_whole(item) for item in value]
            if isinstance(value, dict):
                return {key: _whole(item) for key, item in value.items()}
            return value

        return json.dumps(_whole(self.model_dump(mode="json")), indent=2, ensure_ascii=False) + "\n"


_VERSION_RE = re.compile(r"^(\d+)\.(\d+)$")


def _migrate_0_1(raw: dict) -> dict:
    """0.1 -> 1.0: projects gain created_at (legacy = updated_at); tasks gain
    depends_on (legacy = [])."""
    raw = dict(raw)
    raw["projects"] = [
        {**p, "created_at": p.get("created_at", p.get("updated_at"))}
        for p in raw.get("projects", [])
    ]
    raw["tasks"] = [
        {**t, "depends_on": t.get("depends_on", [])} for t in raw.get("tasks", [])
    ]
    return raw


def _migrate_1_0(raw: dict) -> dict:
    """1.0 -> 1.1: workspace gains labels (legacy = []); tasks gain
    label_ids (legacy = []), parent_id (legacy = None) and
    status_changed_at (legacy = updated_at: a 1.0 file has no finer
    history); workspace gains task_comments + comment_reactions
    (legacy = [])."""
    raw = dict(raw)
    raw["labels"] = raw.get("labels", [])
    raw["task_comments"] = raw.get("task_comments", [])
    raw["comment_reactions"] = raw.get("comment_reactions", [])
    raw["tasks"] = [
        {
            **t,
            "label_ids": t.get("label_ids", []),
            "parent_id": t.get("parent_id"),
            "status_changed_at": t.get("status_changed_at", t.get("updated_at")),
        }
        for t in raw.get("tasks", [])
    ]
    return raw


def _migrate_1_1(raw: dict) -> dict:
    """1.1 -> 1.2: Project and Story become required on tasks (wire v1.2,
    user decision D-E20). Tasks with null/missing links are assigned the
    default "Backlog" project/story; if the document does not define them,
    they are created with deterministic values - mirroring migration 0009
    for the live database."""
    raw = dict(raw)
    TS = "2026-11-30T00:00:00Z"
    projects = [dict(p) for p in raw.get("projects", [])]
    stories = [dict(s) for s in raw.get("stories", [])]
    if not any(p.get("id") == "project-backlog" for p in projects):
        projects.append({
            "id": "project-backlog", "name": "Backlog",
            "description": "Default project: tasks without a project land here.",
            "status": "active", "progress": 0, "created_at": TS, "updated_at": TS,
        })
    if not any(s.get("id") == "story-backlog" for s in stories):
        stories.append({
            "id": "story-backlog", "name": "Backlog",
            "description": "Default story: tasks without a story land here.",
            "progress": 0, "created_at": TS, "updated_at": TS,
        })
    raw["projects"] = projects
    raw["stories"] = stories
    raw["tasks"] = [
        {
            **t,
            "project_id": t.get("project_id") or "project-backlog",
            "story_id": t.get("story_id") or "story-backlog",
        }
        for t in raw.get("tasks", [])
    ]
    return raw


def _migrate_1_2(raw: dict) -> dict:
    """1.2 -> 1.3: planning effort (wire v1.3, migration 0011). Tasks gain
    estimated_effort_hours and owners gain capacity_hours_per_day; a 1.2 file
    has no history for either, so both backfill to the 8h default (one
    workday) - mirroring the column defaults migration 0011 applies to the
    live database."""
    raw = dict(raw)
    raw["owners"] = [
        {**o, "capacity_hours_per_day": o.get("capacity_hours_per_day", 8.0)}
        for o in raw.get("owners", [])
    ]
    raw["tasks"] = [
        {**t, "estimated_effort_hours": t.get("estimated_effort_hours", 8.0)}
        for t in raw.get("tasks", [])
    ]
    return raw


def _migrate_1_3(raw: dict) -> dict:
    """1.3 -> 1.4: the Owner -> Member cutover (User Login epic; mirrors
    migration 0013 for the database and migrate13() in src/lib/schema.ts for
    the browser parser - the three must agree, byte-for-byte on exports).

    Deliberately tolerant in BOTH directions: the chain may run on documents
    whose version stamp trails their shape, and a MALFORMED old file must
    stay malformed - missing keys are never invented (validation rejects
    them, exactly as the v1.3 rules did; the reject_missing_owner fixture
    pins that agreement)."""
    raw = dict(raw)

    # 1. The workspace block. Deterministic: the timestamps ride on the
    #    document's own exported_at, so re-importing a migrated file is
    #    byte-stable (the crosscheck's stability guarantee).
    if not isinstance(raw.get("workspace"), dict):
        stamp = raw.get("exported_at")
        raw["workspace"] = {
            "id": "workspace-legacy",
            "name": "BeanBoss",
            "assignee_member_id": None,
            "created_at": stamp if isinstance(stamp, str) else "",
            "updated_at": stamp if isinstance(stamp, str) else "",
        }

    # Ids and person references: owner-* -> member-* (a pure prefix swap - a
    # valid v1.3 document cannot contain member-* ids, so it is a bijection).
    def to_member_id(value: object) -> object:
        if isinstance(value, str) and value.startswith("owner-"):
            return "member-" + value[len("owner-"):]
        return value

    # 2. owners -> members: team_id -> team_ids [team_id] (many-to-many starts
    #    from single membership), role defaults to developer (the safe default
    #    for legacy people - an imported file grants no privileges),
    #    account_id null (accounts are auth-domain, not workspace data).
    if isinstance(raw.get("owners"), list):
        members = []
        for owner in raw["owners"]:
            if not isinstance(owner, dict):
                members.append(owner)
                continue
            rest = {k: v for k, v in owner.items() if k != "team_id"}
            rest["id"] = to_member_id(rest.get("id"))
            # A missing team_id becomes [None] -> validation rejects it (the
            # file stays malformed; we never invent a value).
            rest["team_ids"] = [owner.get("team_id")]
            rest["role"] = "developer"
            rest["account_id"] = None
            members.append(rest)
        raw["members"] = members
        del raw["owners"]
    elif "members" not in raw:
        raw["members"] = []

    # 3. tasks.owner_id -> assignee_id (the value may legitimately be null
    #    from v1.4 on; a MISSING key stays missing -> validation rejects it).
    if isinstance(raw.get("tasks"), list):
        tasks = []
        for task in raw["tasks"]:
            if isinstance(task, dict) and "owner_id" in task:
                rest = {k: v for k, v in task.items() if k != "owner_id"}
                rest["assignee_id"] = to_member_id(task["owner_id"])
                tasks.append(rest)
            else:
                tasks.append(task)
        raw["tasks"] = tasks

    # 4. Person references on the discussion collections: comments keep
    #    author_id (values rewritten); reactions rename owner_id -> author_id
    #    (the "owner" concept is fully deprecated - TERMINOLOGY.md §2).
    if isinstance(raw.get("task_comments"), list):
        comments = []
        for comment in raw["task_comments"]:
            if isinstance(comment, dict) and "author_id" in comment:
                comments.append({**comment, "author_id": to_member_id(comment["author_id"])})
            else:
                comments.append(comment)
        raw["task_comments"] = comments
    if isinstance(raw.get("comment_reactions"), list):
        reactions = []
        for reaction in raw["comment_reactions"]:
            if isinstance(reaction, dict) and "owner_id" in reaction:
                rest = {k: v for k, v in reaction.items() if k != "owner_id"}
                rest["author_id"] = to_member_id(reaction["owner_id"])
                reactions.append(rest)
            else:
                reactions.append(reaction)
        raw["comment_reactions"] = reactions

    # 5. Activity vocabulary: owner_* types, the owner entity type, and the
    #    entity ids. Prose messages are history and stay as recorded.
    if isinstance(raw.get("activities"), list):
        activities = []
        for event in raw["activities"]:
            if not isinstance(event, dict):
                activities.append(event)
                continue
            item = dict(event)
            kind = item.get("type")
            if isinstance(kind, str) and kind.startswith("owner_"):
                item["type"] = "member_" + kind[len("owner_"):]
            if item.get("entity_type") == "owner":
                item["entity_type"] = "member"
            if "entity_id" in item:
                item["entity_id"] = to_member_id(item["entity_id"])
            activities.append(item)
        raw["activities"] = activities

    return raw


_MIGRATIONS: dict[tuple[int, int], tuple] = {
    (0, 1): (_migrate_0_1, (1, 0)),
    (1, 0): (_migrate_1_0, (1, 1)),
    (1, 1): (_migrate_1_1, (1, 2)),
    (1, 2): (_migrate_1_2, (1, 3)),
    (1, 3): (_migrate_1_3, (1, 4)),
}


def import_workspace(text: str) -> WorkspaceDocument:
    """Strict importer: version gate -> ordered migrations -> full validation.

    Files are all-or-nothing (§3.3): any violated invariant rejects the whole
    document; there is no salvage mode.
    """
    import json

    try:
        payload = json.loads(text)
    except ValueError as exc:
        raise ValueError(f"not valid JSON: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError("workspace file must contain a single JSON object")
    version = payload.get("schema_version")
    match = _VERSION_RE.match(version) if isinstance(version, str) else None
    if match is None:
        raise ValueError(f"unsupported or missing schema_version: {version!r} (expected MAJOR.MINOR)")
    major, minor = int(match.group(1)), int(match.group(2))
    if major > 1:
        raise ValueError(f"unsupported schema_version major {major} (this importer supports up to 1.x)")
    raw = dict(payload)
    cursor = (major, minor)
    migrated = False
    while cursor < (1, 4):
        step = _MIGRATIONS.get(cursor)
        if step is None:
            raise ValueError(f"unsupported schema_version {cursor[0]}.{cursor[1]} (no migration path)")
        raw, cursor = step[0](raw), step[1]
        migrated = True
    if cursor > (1, 4):
        raise ValueError(f"unsupported schema_version {cursor[0]}.{cursor[1]} (no migration path)")
    if migrated:
        raw["schema_version"] = f"{cursor[0]}.{cursor[1]}"
    return WorkspaceDocument.model_validate(raw)