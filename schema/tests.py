"""Test suite for the BeanBoss workspace schema. Run with plain:

    python3 schema/tests.py

No dependencies beyond pydantic. Exit code 0 = all cases pass.
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from pydantic import ValidationError  # noqa: E402

from schema.models import import_workspace  # noqa: E402

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


def error_text(exc: Exception) -> str:
    if isinstance(exc, ValidationError):
        parts = []
        for error in exc.errors():
            loc = ".".join(str(part) for part in error["loc"]) or "<root>"
            parts.append(f"{loc}: {error['msg']}")
        return "\n".join(parts)
    return str(exc)


CASES: list[tuple[str, str, str]] = [
    # (fixture, "accept" | "reject", substring the error text must contain)
    # The v1.0-v1.3 fixtures are migration inputs: their violations are named
    # at the v1.4 level (the chain rewrites owner_id -> assignee_id etc.
    # before validation runs - the migration must not paper over them).
    ("valid_full.json", "accept", ""),
    ("valid_empty.json", "accept", ""),
    ("migrate_0_1.json", "accept", ""),
    ("valid_v11.json", "accept", ""),
    ("valid_v12.json", "accept", ""),
    ("valid_v13.json", "accept", ""),
    ("valid_deleted_story_feed.json", "accept", ""),
    ("reject_dangling_story_activity.json", "reject", "activities[0].entity_id dangling reference"),
    ("reject_duplicate_pk.json", "reject", "duplicate primary key"),
    ("reject_dangling_project.json", "reject", "tasks[0].project_id dangling reference"),
    ("reject_dangling_story.json", "reject", "tasks[0].story_id dangling reference"),
    ("reject_missing_task_project.json", "reject", "project_id"),
    ("reject_null_task_story.json", "reject", "story_id"),
    ("reject_dangling_owner.json", "reject", "tasks[0].assignee_id dangling reference"),
    ("reject_dangling_label.json", "reject", "tasks[0].label_ids[0] dangling reference"),
    ("reject_duplicate_label_name.json", "reject", "duplicate label name"),
    ("reject_dangling_comment.json", "reject", "task_comments[0].task_id dangling reference"),
    ("reject_dangling_reaction.json", "reject", "comment_reactions[0].comment_id dangling reference"),
    ("reject_duplicate_reaction.json", "reject", "duplicate reaction"),
    ("reject_missing_owner.json", "reject", "assignee_id"),
    ("reject_dangling_team.json", "reject", "members[0].team_ids[0] dangling reference"),
    ("reject_self_dependency.json", "reject", "self-dependency"),
    ("reject_cycle.json", "reject", "dependency cycle"),
    ("reject_duplicate_dependency.json", "reject", "duplicate dependency id"),
    ("reject_extra_key.json", "reject", "Extra inputs"),
    ("reject_missing_key.json", "reject", "status"),
    ("reject_bad_enum.json", "reject", "tasks.0.status"),
    ("reject_progress_101.json", "reject", "progress"),
    ("reject_bad_date.json", "reject", "due_date"),
    ("reject_bad_timestamp.json", "reject", "timestamp must be ISO-8601 UTC"),
    ("reject_wrong_version.json", "reject", "unsupported schema_version major 2"),
    ("reject_bad_capacity.json", "reject", "members.0.capacity_hours_per_day"),
    ("reject_bad_capacity_high.json", "reject", "members.0.capacity_hours_per_day"),
    ("reject_bad_effort.json", "reject", "tasks.0.estimated_effort_hours"),
    # v1.4-native rejects (User Login epic): one violation each, at the
    # v1.4 level (the chain passes v1.4 documents through untouched).
    ("reject_dangling_assignee.json", "reject", "tasks[0].assignee_id dangling reference"),
    ("reject_unknown_team.json", "reject", "members[0].team_ids[0] dangling reference"),
    ("reject_bad_role.json", "reject", "role"),
    ("reject_missing_workspace.json", "reject", "workspace"),
]


def read(name: str) -> str:
    with open(os.path.join(FIXTURES, name), encoding="utf-8") as handle:
        return handle.read()


def main() -> int:
    failures = 0

    def check(name: str, ok: bool, extra: str = "") -> None:
        nonlocal failures
        if ok:
            print(f"PASS {name}")
        else:
            failures += 1
            print(f"FAIL {name} {extra}")

    for fixture, expectation, substring in CASES:
        text = read(fixture)
        try:
            doc = import_workspace(text)
            if expectation == "accept":
                check(f"accept {fixture}", True)
                # v1.4-native fixtures (valid_full/valid_empty after the
                # re-base) round-trip byte-identically; older fixtures migrate
                # to 1.4 - the export differs from the source but must be
                # byte-stable on re-import (the same guarantee the TS parser's
                # crosscheck proves).
                if json.loads(text).get("schema_version") == "1.4":
                    check(
                        f"roundtrip byte-identical {fixture}",
                        doc.export_json() == text,
                    )
                else:
                    check(
                        f"migrated export stable {fixture}",
                        import_workspace(doc.export_json()).export_json()
                        == doc.export_json(),
                    )
                check(
                    f"deterministic export {fixture}",
                    doc.export_json() == doc.export_json(),
                )
            else:
                check(f"reject {fixture}", False, "(was accepted)")
        except ValueError as exc:
            if expectation == "reject":
                blob = error_text(exc)
                check(
                    f"reject {fixture} names the violation",
                    substring in blob,
                    f"(got: {blob[:120]!r})" if substring not in blob else "",
                )
            else:
                check(f"accept {fixture}", False, f"(rejected: {error_text(exc)[:120]})")

    # Migration specifics: a 0.1 document chains 0.1 -> 1.0 -> 1.1 -> 1.2
    # -> 1.3 -> 1.4 with legacy defaults at each step.
    doc = import_workspace(read("migrate_0_1.json"))
    check("migration yields schema_version 1.4", doc.schema_version == "1.4")
    check(
        "migration fills project created_at from updated_at",
        doc.projects[0].created_at == doc.projects[0].updated_at,
    )
    check("migration fills missing depends_on with []", doc.tasks[0].depends_on == [])
    check("migration backfills labels and label_ids with []",
          doc.labels == [] and doc.tasks[0].label_ids == [])
    check("migration backfills status_changed_at from updated_at",
          doc.tasks[0].status_changed_at == doc.tasks[0].updated_at)
    check("migration backfills parent_id with None", doc.tasks[0].parent_id is None)
    check("migration backfills task_comments and comment_reactions with []",
          doc.task_comments == [] and doc.comment_reactions == [])
    check("migration 1.1->1.2 adds the Backlog project",
          any(p.id == "project-backlog" for p in doc.projects))
    check("migration 1.1->1.2 adds the Backlog story",
          any(s.id == "story-backlog" for s in doc.stories))
    v11 = import_workspace(read("valid_v11.json"))
    check("migration 1.1->1.2 backfills null project/story onto Backlog",
          all(t.project_id == "project-backlog" and t.story_id == "story-backlog"
              for t in v11.tasks))

    # v1.3 -> 1.4 cutover (User Login epic): the Owner -> Member deprecation,
    # the workspace block, the assignee rewrite, and the activity vocabulary.
    v13 = import_workspace(read("valid_v13.json"))
    check("migration 1.3->1.4 yields schema_version 1.4", v13.schema_version == "1.4")
    check(
        "migration 1.3->1.4 converts owners to member ids",
        len(v13.members) > 0 and all(m.id.startswith("member-") for m in v13.members),
    )
    check(
        "migration 1.3->1.4 single-team membership from team_id",
        all(len(m.team_ids) == 1 and m.team_ids[0].startswith("team-") for m in v13.members),
    )
    check(
        "migration 1.3->1.4 legacy role is developer + no account",
        all(m.role == "developer" and m.account_id is None for m in v13.members),
    )
    check(
        "migration 1.3->1.4 rewrites task assignment to member ids",
        all(t.assignee_id is None or t.assignee_id.startswith("member-") for t in v13.tasks),
    )
    check(
        "migration 1.3->1.4 synthesizes the workspace block deterministically",
        v13.workspace.id == "workspace-legacy"
        and v13.workspace.name == "BeanBoss"
        and v13.workspace.assignee_member_id is None
        and v13.workspace.created_at == v13.exported_at
        and v13.workspace.updated_at == v13.exported_at,
    )
    check(
        "migration 1.3->1.4 rewrites person references (comments/reactions)",
        all(c.author_id is None or c.author_id.startswith("member-") for c in v13.task_comments)
        and all(r.author_id.startswith("member-") for r in v13.comment_reactions),
    )

    # Activity vocabulary rewrite: inject an owner_created event into a v1.3
    # document - the migration rewrites the vocabulary while preserving the
    # prose message (history, flagged interpretation #7).
    v13_raw = json.loads(read("valid_v13.json"))
    v13_raw["activities"].append(
        {
            "id": "activity-owner-1",
            "type": "owner_created",
            "entity_type": "owner",
            "entity_id": v13_raw["owners"][0]["id"],
            "entity_label": "Maya Chen",
            "message": "Owner “Maya Chen” created",
            "timestamp": "2026-11-30T10:00:00Z",
        }
    )
    v13b = import_workspace(json.dumps(v13_raw))
    last = v13b.activities[-1]
    check(
        "migration 1.3->1.4 rewrites the activity vocabulary",
        last.type.value == "member_created"
        and last.entity_type.value == "member"
        and last.entity_id == "member-" + v13_raw["owners"][0]["id"][len("owner-"):]
        and last.message == "Owner “Maya Chen” created",
    )

    # Round-trip idempotence on a non-trivial document (import -> export -> import).
    full = import_workspace(read("valid_full.json"))
    again = import_workspace(full.export_json())
    check("re-imported document is equal", again == full)

    # Activity reference rules (beyond the fixture coverage).
    base = read("valid_full.json")

    doc_obj = json.loads(base)
    doc_obj["activities"][0]["entity_type"] = "task"
    doc_obj["activities"][2]["entity_type"] = "task"  # system event must stay null
    try:
        import_workspace(json.dumps(doc_obj))
        check("system event with entity_type rejected", False, "(was accepted)")
    except ValueError as exc:
        check("system event with entity_type rejected", "must be null for system" in error_text(exc))

    doc_obj2 = json.loads(base)
    doc_obj2["activities"][0]["entity_type"] = None
    try:
        import_workspace(json.dumps(doc_obj2))
        check("non-system event without entity_type rejected", False, "(was accepted)")
    except ValueError as exc:
        check(
            "non-system event without entity_type rejected",
            "entity_type is required" in error_text(exc),
        )

    # Id-prefix discipline: a task referencing a story id as project.
    doc_obj3 = json.loads(base)
    doc_obj3["tasks"][0]["project_id"] = "story-data-layer"
    try:
        import_workspace(json.dumps(doc_obj3))
        check("prefix-mismatched reference rejected", False, "(was accepted)")
    except ValueError as exc:
        check(
            "prefix-mismatched reference rejected",
            "id prefix" in error_text(exc),
        )

    print()
    if failures == 0:
        print("ALL SCHEMA TESTS PASSED")
        return 0
    print(f"{failures} SCHEMA TEST(S) FAILED")
    return 1


if __name__ == "__main__":
    sys.exit(main())