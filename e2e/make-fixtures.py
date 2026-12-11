"""Generate schema/fixtures/*.json (dev tooling; the fixtures are the artifact).

Valid fixtures are written through the exporter so they are canonical by
construction (fixed field order, 2-space indent, Z timestamps, one LF).
Reject fixtures are minimal documents with exactly one violation each.
"""
import json
import os
import sys

sys.path.insert(0, ".")
from schema.models import import_workspace  # noqa: E402

T = "2026-11-19T02:00:00Z"
T2 = "2026-11-19T03:30:00Z"

FULL = {
    "schema_version": "1.0",
    "exported_at": T2,
    "teams": [
        {
            "id": "team-beanboss-core",
            "name": "BeanBoss Core",
            "description": "The crew that builds and maintains BeanBoss.",
            "created_at": T,
            "updated_at": T,
        }
    ],
    "owners": [
        {
            "id": "owner-maya-chen",
            "name": "Maya Chen",
            "team_id": "team-beanboss-core",
            "created_at": T,
            "updated_at": T,
        },
        {
            "id": "owner-sam-okafor",
            "name": "Sam Okafor",
            "team_id": "team-beanboss-core",
            "created_at": T,
            "updated_at": T,
        },
    ],
    "projects": [
        {
            "id": "project-beanboss-self",
            "name": "BeanBoss \u2014 App Development",
            "description": "BeanBoss's own development backlog.",
            "status": "active",
            "progress": 50,
            "created_at": T,
            "updated_at": T2,
        }
    ],
    "stories": [
        {
            "id": "story-data-layer",
            "name": "Self-hosted data layer",
            "description": "Persist and move the workspace.",
            "progress": 50,
            "created_at": T,
            "updated_at": T2,
        }
    ],
    "tasks": [
        {
            "id": "task-design-json-model",
            "title": "Design JSON data model with task dependencies",
            "description": "Pydantic models as the single source of truth.",
            "owner_id": "owner-maya-chen",
            "project_id": "project-beanboss-self",
            "story_id": "story-data-layer",
            "status": "in_progress",
            "priority": "high",
            "due_date": "2026-11-23",
            "depends_on": [],
            "created_at": T,
            "updated_at": T2,
        },
        {
            "id": "task-export-import",
            "title": "Export and import workspace as JSON",
            "description": "Download and restore the workspace.",
            "owner_id": "owner-sam-okafor",
            "project_id": "project-beanboss-self",
            "story_id": "story-data-layer",
            "status": "todo",
            "priority": "medium",
            "due_date": "2026-11-26",
            "depends_on": ["task-design-json-model"],
            "created_at": T,
            "updated_at": T,
        },
        {
            "id": "task-search",
            "title": "Search across tasks",
            "description": "",
            "owner_id": "owner-sam-okafor",
            "project_id": None,
            "story_id": None,
            "status": "done",
            "priority": "medium",
            "due_date": "2026-11-24",
            "depends_on": [],
            "created_at": T,
            "updated_at": T2,
        },
    ],
    "activities": [
        {
            "id": "activity-a1",
            "type": "task_status_changed",
            "entity_type": "task",
            "entity_id": "task-design-json-model",
            "entity_label": "Design JSON data model with task dependencies",
            "message": "Task \u201cDesign JSON data model\u2026\u201d moved to In Progress",
            "timestamp": T2,
        },
        {
            "id": "activity-a2",
            "type": "task_deleted",
            "entity_type": "task",
            "entity_id": "task-already-gone",
            "entity_label": "Scratch task",
            "message": "Task \u201cScratch task\u201d deleted",
            "timestamp": T,
        },
        {
            "id": "activity-a3",
            "type": "system",
            "entity_type": None,
            "entity_id": None,
            "entity_label": None,
            "message": "Sample workspace initialized",
            "timestamp": T,
        },
    ],
}

EMPTY = {
    "schema_version": "1.0",
    "exported_at": T,
    "teams": [],
    "owners": [],
    "projects": [],
    "stories": [],
    "tasks": [],
    "activities": [],
}

MINIMAL = {
    "schema_version": "1.0",
    "exported_at": T,
    "teams": [
        {"id": "team-t", "name": "T", "description": "", "created_at": T, "updated_at": T}
    ],
    "owners": [
        {"id": "owner-o", "name": "O", "team_id": "team-t", "created_at": T, "updated_at": T}
    ],
    "projects": [
        {
            "id": "project-p",
            "name": "P",
            "description": "",
            "status": "active",
            "progress": 0,
            "created_at": T,
            "updated_at": T,
        }
    ],
    "stories": [
        {"id": "story-s", "name": "S", "description": "", "progress": 0, "created_at": T, "updated_at": T}
    ],
    "tasks": [
        {
            "id": "task-a",
            "title": "A",
            "description": "",
            "owner_id": "owner-o",
            "project_id": "project-p",
            "story_id": "story-s",
            "status": "todo",
            "priority": "high",
            "due_date": "2026-12-01",
            "depends_on": [],
            "created_at": T,
            "updated_at": T,
        }
    ],
    "activities": [
        {
            "id": "activity-1",
            "type": "task_created",
            "entity_type": "task",
            "entity_id": "task-a",
            "entity_label": "A",
            "message": "Task \u201cA\u201d created",
            "timestamp": T,
        }
    ],
}


def clone(d):
    return json.loads(json.dumps(d))


def build():
    out = {}
    # Valid fixtures: canonical bytes via the strict importer (version gate +
    # ordered migrations) + exporter - the FULL/EMPTY dicts are v1.0-shaped,
    # so this also proves the migration chain runs on every regeneration
    # (0.1 -> ... -> 1.3 -> 1.4: the Owner -> Member cutover included).
    out["valid_full.json"] = import_workspace(json.dumps(FULL)).export_json()
    out["valid_empty.json"] = import_workspace(json.dumps(EMPTY)).export_json()

    def reject(name, mutate):
        doc = clone(MINIMAL)
        mutate(doc)
        out[name] = json.dumps(doc, indent=2) + "\n"

    def dup_pk(d):
        d["tasks"].append(clone(d["tasks"][0]))

    def dangling_project(d):
        d["tasks"][0]["project_id"] = "project-ghost"

    def dangling_story(d):
        d["tasks"][0]["story_id"] = "story-ghost"

    def dangling_owner(d):
        d["tasks"][0]["owner_id"] = "owner-ghost"

    def missing_owner(d):
        del d["tasks"][0]["owner_id"]

    def dangling_team(d):
        d["owners"][0]["team_id"] = "team-ghost"

    def self_dep(d):
        d["tasks"][0]["depends_on"] = ["task-a"]

    def cycle(d):
        b = clone(d["tasks"][0])
        b["id"] = "task-b"
        b["title"] = "B"
        d["tasks"].append(b)
        d["tasks"][0]["depends_on"] = ["task-b"]
        d["tasks"][1]["depends_on"] = ["task-a"]

    def dup_dep(d):
        b = clone(d["tasks"][0])
        b["id"] = "task-b"
        b["title"] = "B"
        d["tasks"].append(b)
        d["tasks"][0]["depends_on"] = ["task-b", "task-b"]

    def extra_key(d):
        d["tasks"][0]["bogus_field"] = True

    def missing_key(d):
        del d["tasks"][0]["status"]

    def bad_enum(d):
        d["tasks"][0]["status"] = "Done"

    def progress_101(d):
        d["projects"][0]["progress"] = 101

    def bad_date(d):
        d["tasks"][0]["due_date"] = "2026-13-40"

    def bad_timestamp(d):
        d["tasks"][0]["created_at"] = "2026-11-19T02:00:00"

    def wrong_version(d):
        d["schema_version"] = "2.0"

    def bad_capacity(d):
        d["owners"][0]["capacity_hours_per_day"] = 0

    def bad_capacity_high(d):
        d["owners"][0]["capacity_hours_per_day"] = 24.5

    def bad_effort(d):
        d["tasks"][0]["estimated_effort_hours"] = 0

    reject("reject_duplicate_pk.json", dup_pk)
    reject("reject_dangling_project.json", dangling_project)
    reject("reject_dangling_story.json", dangling_story)
    reject("reject_dangling_owner.json", dangling_owner)
    reject("reject_missing_owner.json", missing_owner)
    reject("reject_dangling_team.json", dangling_team)
    reject("reject_self_dependency.json", self_dep)
    reject("reject_cycle.json", cycle)
    reject("reject_duplicate_dependency.json", dup_dep)
    reject("reject_extra_key.json", extra_key)
    reject("reject_missing_key.json", missing_key)
    reject("reject_bad_enum.json", bad_enum)
    reject("reject_progress_101.json", progress_101)
    reject("reject_bad_date.json", bad_date)
    reject("reject_bad_timestamp.json", bad_timestamp)
    reject("reject_wrong_version.json", wrong_version)
    reject("reject_bad_capacity.json", bad_capacity)
    reject("reject_bad_capacity_high.json", bad_capacity_high)
    reject("reject_bad_effort.json", bad_effort)

    # v1.4-native rejects (User Login epic): built on the RE-BASED valid
    # document (the v1.0-shaped FULL through the migration chain -> canonical
    # v1.4 bytes -> dict), each carrying exactly one v1.4-level violation.
    # v1.4 documents pass the chain through untouched, so these pin the
    # v1.4 rules themselves (docs/auth/DESIGN.md §3).
    base_v14 = json.loads(import_workspace(json.dumps(FULL)).export_json())

    def v14_reject(name, mutate):
        doc = clone(base_v14)
        mutate(doc)
        out[name] = json.dumps(doc, indent=2) + "\n"

    def dangling_assignee(d):
        d["tasks"][0]["assignee_id"] = "member-ghost"

    def unknown_team(d):
        d["members"][0]["team_ids"] = ["team-ghost"]

    def bad_role(d):
        d["members"][0]["role"] = "owner"

    def missing_workspace(d):
        del d["workspace"]

    v14_reject("reject_dangling_assignee.json", dangling_assignee)
    v14_reject("reject_unknown_team.json", unknown_team)
    v14_reject("reject_bad_role.json", bad_role)
    v14_reject("reject_missing_workspace.json", missing_workspace)

    # Pre-1.0 format: projects lack created_at, tasks lack depends_on.
    migrated = clone(MINIMAL)
    migrated["schema_version"] = "0.1"
    del migrated["projects"][0]["created_at"]
    del migrated["tasks"][0]["depends_on"]
    out["migrate_0_1.json"] = json.dumps(migrated, indent=2) + "\n"
    return out


if __name__ == "__main__":
    target = os.path.join(os.path.dirname(__file__), "..", "schema", "fixtures")
    os.makedirs(target, exist_ok=True)
    for name, text in build().items():
        path = os.path.join(target, name)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(text)
        print(f"wrote {path} ({len(text)} bytes)")