import { describe, expect, it } from "vitest";
import {
  fromWire,
  parseWorkspace,
  serializeWorkspace,
  toWire,
  type WireDocument,
  type WorkspaceData,
} from "./schema";
import type {
  ActivityEvent,
  CommentReaction,
  Member,
  Project,
  Story,
  Task,
  TaskComment,
  Team,
} from "./types";

const NOW = "2026-11-22T12:00:00Z";
const LATER = "2026-11-22T13:00:00Z";

const team: Team = { id: "team-core", name: "Core", description: "", createdAt: NOW, updatedAt: LATER };
const member: Member = {
  id: "member-maya",
  name: "Maya Chen",
  teamIds: ["team-core"],
  role: "developer",
  accountId: null,
  capacityHoursPerDay: 8,
  createdAt: NOW,
  updatedAt: LATER,
};
const project: Project = {
  id: "project-dev",
  name: "Dev",
  description: "",
  status: "active",
  progress: 50,
  createdAt: NOW,
  updatedAt: LATER,
};
const story: Story = {
  id: "story-tech",
  name: "Tech Enablements",
  description: "",
  progress: 0,
  createdAt: NOW,
  updatedAt: LATER,
};
const taskA: Task = {
  id: "task-a",
  title: "First task",
  description: "",
  projectId: "project-dev",
  assigneeId: "member-maya",
  storyId: "story-tech",
  parentId: null,
  dependsOn: [],
  labelIds: [],
  status: "todo",
  priority: "high",
  dueDate: "2026-12-01",
  createdAt: NOW,
  updatedAt: LATER,
  statusChangedAt: LATER,
  estimatedEffortHours: 8,
};
const taskB: Task = { ...taskA, id: "task-b", title: "Second task", dependsOn: ["task-a"], status: "in_progress" };
const activity: ActivityEvent = {
  id: "activity-1",
  type: "task_created",
  entityType: "task",
  entityId: "task-a",
  entityLabel: "First task",
  message: "Task “First task” created",
  timestamp: LATER,
};

const commentA: TaskComment = {
  id: "comment-a",
  taskId: "task-a",
  authorId: "member-maya",
  body: "Looking good — picking this up.",
  createdAt: LATER,
  updatedAt: LATER,
};
const reactionA: CommentReaction = {
  id: "reaction-a",
  commentId: "comment-a",
  authorId: "member-maya",
  emoji: "👍",
  createdAt: LATER,
};

function workspaceData(): WorkspaceData {
  return {
    workspace: {
      id: "workspace-core",
      name: "Core",
      assigneeMemberId: null,
      createdAt: NOW,
      updatedAt: LATER,
    },
    teams: [{ ...team }],
    members: [{ ...member }],
    projects: [{ ...project }],
    stories: [{ ...story }],
    labels: [],
    tasks: [{ ...taskA }, { ...taskB }],
    taskComments: [{ ...commentA }],
    commentReactions: [{ ...reactionA }],
    activities: [{ ...activity }],
  };
}

/** A valid v1.4 document: toWire emits it and the parser passes it through. */
function v14Doc(): WireDocument {
  const base = parseWorkspace(JSON.stringify(toWire(workspaceData())));
  if (!base.ok) throw new Error("baseline document must parse: " + base.errors.join("; "));
  return JSON.parse(JSON.stringify(base.doc));
}

/** Serialize a deep copy of a valid v1.4 document, apply a mutation, and return
 *  the parser's errors - the mutation must break exactly the rule under test. */
function errorsFor(mutate: (doc: WireDocument) => void): string[] {
  const doc = v14Doc();
  mutate(doc);
  const result = parseWorkspace(JSON.stringify(doc));
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.errors;
}

/** Type escape hatch for shape-mangling mutations (unknown/missing keys). */
const loose = <T>(value: T): Record<string, unknown> => value as Record<string, unknown>;

describe("toWire / fromWire round-trip", () => {
  it("maps domain state to the snake_case wire format", () => {
    const wire = toWire(workspaceData());
    expect(wire.schema_version).toBe("1.4");
    expect(wire.tasks[0].assignee_id).toBe("member-maya");
    expect(wire.tasks[1].depends_on).toEqual(["task-a"]);
    expect(wire.tasks[0].label_ids).toEqual([]);
    expect(wire.tasks[0].parent_id).toBeNull();
    expect(wire.tasks[0].status_changed_at).toBe(LATER);
    expect(wire.members[0].team_ids).toEqual(["team-core"]);
    expect(wire.activities[0].entity_type).toBe("task");
  });

  it("serializes to the canonical byte stream and parses it back losslessly", () => {
    const text = serializeWorkspace(toWire(workspaceData()));
    expect(text.startsWith('{\n  "schema_version": "1.4",')).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
    // The runtime and the parser are both v1.4 now (the E39.3/E39.4 atomic
    // cutover): the serialized document parses through untouched and
    // re-serializes byte-identically. (The v1.3 -> v1.4 migration of older
    // exports is pinned by the suite at the end.)
    const parsed = parseWorkspace(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.doc.members[0].id).toBe("member-maya");
    expect(parsed.doc.tasks[0].assignee_id).toBe("member-maya");
    expect(parsed.doc.workspace.id).toBe("workspace-core");
    const again = parseWorkspace(serializeWorkspace(parsed.doc));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(serializeWorkspace(again.doc)).toBe(serializeWorkspace(parsed.doc));
  });

  it("normalizes fractional-second timestamps to second precision", () => {
    const wire = toWire(workspaceData());
    wire.tasks[0].created_at = "2026-11-22T12:00:00.123Z";
    expect(serializeWorkspace(wire)).toContain('"created_at": "2026-11-22T12:00:00Z"');
  });
});

describe("comments + reactions (wire v1.1)", () => {
  it("maps domain comments/reactions to the wire format and back", () => {
    const wire = toWire(workspaceData());
    expect(wire.task_comments[0].task_id).toBe("task-a");
    expect(wire.task_comments[0].author_id).toBe("member-maya");
    expect(wire.comment_reactions[0].comment_id).toBe("comment-a");
    expect(wire.comment_reactions[0].author_id).toBe("member-maya");
    const roundTripped = fromWire(wire);
    expect(roundTripped.taskComments).toEqual(workspaceData().taskComments);
    expect(roundTripped.commentReactions).toEqual(workspaceData().commentReactions);
  });

  it("serializes comments between tasks and activities (canonical order)", () => {
    const text = serializeWorkspace(toWire(workspaceData()));
    const tasksIdx = text.indexOf('"tasks": [');
    const commentsIdx = text.indexOf('"task_comments": [');
    const reactionsIdx = text.indexOf('"comment_reactions": [');
    const activitiesIdx = text.indexOf('"activities": [');
    expect(tasksIdx).toBeLessThan(commentsIdx);
    expect(commentsIdx).toBeLessThan(reactionsIdx);
    expect(reactionsIdx).toBeLessThan(activitiesIdx);
    // The current-version document migrates to v1.4 and validates.
    expect(parseWorkspace(text).ok).toBe(true);
  });

  it("accepts a document without the discussion collections (defaults to empty)", () => {
    const doc = JSON.parse(JSON.stringify(toWire(workspaceData())));
    delete doc.task_comments;
    delete doc.comment_reactions;
    const result = parseWorkspace(JSON.stringify(doc));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.task_comments).toEqual([]);
    expect(result.doc.comment_reactions).toEqual([]);
  });

  it("rejects a comment with a dangling task_id", () => {
    const errors = errorsFor((doc) => {
      doc.task_comments[0].task_id = "task-nope";
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        "task_comments[0].task_id dangling reference 'task-nope'",
      ]),
    );
  });

  it("rejects a comment with a dangling author_id (null is allowed)", () => {
    const errors = errorsFor((doc) => {
      doc.task_comments[0].author_id = "member-nope";
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        "task_comments[0].author_id dangling reference 'member-nope'",
      ]),
    );
    const cleared = JSON.parse(JSON.stringify(toWire(workspaceData()))) as {
      task_comments: Array<{ author_id: unknown }>;
    };
    cleared.task_comments[0].author_id = null;
    expect(parseWorkspace(JSON.stringify(cleared)).ok).toBe(true);
  });

  it("rejects comment/reaction shape violations (keys, id patterns, body, emoji)", () => {
    expect(
      errorsFor((doc) => {
        doc.task_comments[0].task_id = "task-nope";
      }).length,
    ).toBeGreaterThan(0);
    expect(
      errorsFor((doc) => {
        (doc.task_comments[0] as unknown as Record<string, unknown>).bogus = "x";
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("task_comments[0]"),
      ]),
    );
    expect(
      errorsFor((doc) => {
        doc.task_comments[0].id = "note-a";
      }),
    ).toEqual(expect.arrayContaining([expect.stringContaining("task_comments[0].id")]));
    expect(
      errorsFor((doc) => {
        doc.task_comments[0].body = "";
      }),
    ).toEqual(expect.arrayContaining([expect.stringContaining("task_comments[0].body")]));
    expect(
      errorsFor((doc) => {
        doc.comment_reactions[0].emoji = "🚀";
      }),
    ).toEqual(expect.arrayContaining([expect.stringContaining("comment_reactions[0].emoji")]));
    expect(
      errorsFor((doc) => {
        doc.comment_reactions[0].id = "thumb-a";
      }),
    ).toEqual(expect.arrayContaining([expect.stringContaining("comment_reactions[0].id")]));
  });

  it("rejects reactions with dangling comment/author references", () => {
    const danglingComment = errorsFor((doc) => {
      doc.comment_reactions[0].comment_id = "comment-nope";
    });
    expect(danglingComment).toEqual(
      expect.arrayContaining([
        "comment_reactions[0].comment_id dangling reference 'comment-nope'",
      ]),
    );
    // v1.4: the reaction's person reference is author_id (renamed from
    // owner_id - the "owner" concept is fully deprecated).
    const danglingAuthor = errorsFor((doc) => {
      doc.comment_reactions[0].author_id = "member-nope";
    });
    expect(danglingAuthor).toEqual(
      expect.arrayContaining([
        "comment_reactions[0].author_id dangling reference 'member-nope'",
      ]),
    );
  });

  it("rejects a duplicate (comment, author, emoji) reaction", () => {
    const errors = errorsFor((doc) => {
      const other: WireDocument["task_comments"][number] = {
        id: "comment-b",
        task_id: "task-b",
        author_id: null,
        body: "Second comment",
        created_at: LATER,
        updated_at: LATER,
      };
      doc.task_comments.push(other);
      doc.comment_reactions.push({
        id: "reaction-b",
        comment_id: "comment-a",
        author_id: "member-maya",
        emoji: "👍",
        created_at: LATER,
      });
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        "comment_reactions[1] duplicate reaction (comment, author, emoji) " +
          "('comment-a', 'member-maya', '👍')",
      ]),
    );
  });
});

describe("parseWorkspace rejections", () => {
  it("rejects invalid JSON and non-object payloads", () => {
    const notJson = parseWorkspace("{nope");
    expect(notJson.ok).toBe(false);
    if (!notJson.ok) expect(notJson.errors[0]).toMatch(/^not valid JSON/);
    const notObject = parseWorkspace("[1, 2]");
    expect(notObject.ok).toBe(false);
  });

  it("enforces the version gate", () => {
    expect(errorsFor((d) => void (d.schema_version = "2.0"))[0]).toMatch(/unsupported major 2/);
    expect(errorsFor((d) => void (d.schema_version = "1"))[0]).toMatch(/MAJOR.MINOR/);
    expect(errorsFor((d) => void (d.schema_version = "0.2"))[0]).toMatch(/no migration path/);
    expect(errorsFor((d) => void (d.schema_version = "1.5"))[0]).toMatch(/no migration path/);
  });

  it("migrates 0.1 documents (fills created_at and depends_on)", () => {
    const doc = JSON.parse(JSON.stringify(toWire(workspaceData())));
    doc.schema_version = "0.1";
    delete doc.projects[0].created_at;
    delete doc.tasks[0].depends_on;
    const result = parseWorkspace(JSON.stringify(doc));
    expect(result.ok).toBe(true);
  });

  it("migrates 1.0 documents (fills labels, label_ids and status_changed_at)", () => {
    const doc = JSON.parse(JSON.stringify(toWire(workspaceData())));
    doc.schema_version = "1.0";
    delete doc.labels;
    delete doc.tasks[0].label_ids;
    delete doc.tasks[0].status_changed_at;
    const result = parseWorkspace(JSON.stringify(doc));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.labels).toEqual([]);
    expect(result.doc.tasks[0].label_ids).toEqual([]);
    // A 1.0 file has no finer history than its last update (wire names -
    // parseWorkspace yields the wire document).
    expect(result.doc.tasks[0].status_changed_at).toBe(result.doc.tasks[0].updated_at);
  });

  it("migrates 1.1 documents (backfills null project/story onto Backlog)", () => {
    const doc = JSON.parse(JSON.stringify(toWire(workspaceData())));
    doc.schema_version = "1.1";
    doc.tasks.forEach((t: { project_id?: unknown; story_id?: unknown }) => {
      t.project_id = null;
      t.story_id = null;
    });
    const result = parseWorkspace(JSON.stringify(doc));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.schema_version).toBe("1.4");
    expect(result.doc.tasks[0].project_id).toBe("project-backlog");
    expect(result.doc.tasks[0].story_id).toBe("story-backlog");
    expect(result.doc.projects.some((p) => p.id === "project-backlog")).toBe(true);
    expect(result.doc.stories.some((s) => s.id === "story-backlog")).toBe(true);
  });

  it("rejects 1.2 documents whose tasks lose their project/story", () => {
    const missingProject = errorsFor((d) => void delete loose(d.tasks[0]).project_id);
    expect(missingProject).toContain("tasks[0].project_id: field is required");
    const nullStory = errorsFor((d) => {
      loose(d.tasks[0]).story_id = null;
    });
    expect(nullStory).toContain("tasks[0].story_id: field is required");
  });

  it("accepts activity references covered by a deleted-entity tombstone", () => {
    const wire = JSON.parse(JSON.stringify(toWire(workspaceData())));
    const gone = {
      entity_type: "story",
      entity_id: "story-gone",
      entity_label: "Gone",
      message: "Gone story lifecycle",
    };
    wire.activities.push(
      { id: "activity-sg-created", type: "story_created", ...gone, timestamp: "2026-11-22T14:00:00Z" },
      { id: "activity-sg-deleted", type: "story_deleted", ...gone, timestamp: "2026-11-22T15:00:00Z" },
    );
    expect(parseWorkspace(JSON.stringify(wire)).ok).toBe(true);
    // Without the tombstone the create event is a genuine dangling reference.
    const bare = { ...wire, activities: wire.activities.slice(0, -1) };
    const result = parseWorkspace(JSON.stringify(bare));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toContain("entity_id dangling reference");
    }
  });

  it("requires every collection to be an array", () => {
    expect(errorsFor((d) => void delete loose(d).members)).toEqual(["members: expected an array"]);
  });

  it("forbids unknown fields and requires every declared one", () => {
    const unknown = errorsFor((d) => void (loose(d.tasks[0]).bogus = 1));
    expect(unknown).toContain("tasks[0].bogus: unknown field");
    const missing = errorsFor((d) => void delete loose(d.tasks[0]).title);
    expect(missing).toContain("tasks[0].title: field is required");
  });

  it("enforces id patterns", () => {
    // Renaming the id dangles its references too; the pattern error is first.
    const errors = errorsFor((d) => void (d.tasks[0].id = "Task-a"));
    expect(errors[0]).toBe("tasks[0].id 'Task-a' has an invalid format");
    expect(errors.length).toBeGreaterThan(1); // the cascade is reported as well
  });

  it("enforces enums", () => {
    expect(errorsFor((d) => void (d.tasks[0].status = "nope"))[0]).toMatch(
      /expected one of todo, in_progress, paused, done/,
    );
  });

  it("enforces length limits, including the 2000-char description cap", () => {
    const atCap = JSON.parse(JSON.stringify(toWire(workspaceData())));
    atCap.tasks[0].description = "x".repeat(2000);
    expect(parseWorkspace(JSON.stringify(atCap)).ok).toBe(true);
    const overCap = JSON.parse(JSON.stringify(toWire(workspaceData())));
    overCap.tasks[0].description = "x".repeat(2001);
    expect(parseWorkspace(JSON.stringify(overCap)).ok).toBe(false);
    expect(
      errorsFor((d) => void (d.tasks[0].title = "x".repeat(121))),
    ).toEqual(["tasks[0].title: must be at most 120 characters"]);
  });

  it("enforces calendar dates and ISO-8601 Z timestamps", () => {
    expect(errorsFor((d) => void (d.tasks[0].due_date = "2026-02-30"))[0]).toMatch(
      /not a YYYY-MM-DD calendar date/,
    );
    expect(errorsFor((d) => void (d.tasks[0].created_at = "2026-11-22 12:00:00"))[0]).toMatch(
      /ISO-8601 UTC timestamp with a Z suffix/,
    );
  });

  it("enforces foreign keys with prefix discipline", () => {
    expect(errorsFor((d) => void (d.tasks[0].assignee_id = "member-ghost"))[0]).toMatch(
      /dangling reference 'member-ghost'/,
    );
    // a real task id used where a member id belongs
    expect(errorsFor((d) => void (d.tasks[0].assignee_id = "task-a"))[0]).toMatch(
      /does not carry the member- id prefix/,
    );
    expect(
      errorsFor((d) => {
        d.members[0].team_ids = ["team-ghost"];
      })[0],
    ).toMatch(/dangling reference 'team-ghost'/);
  });

  it("enforces dependency rules: self, duplicates, dangling", () => {
    expect(errorsFor((d) => void (d.tasks[0].depends_on = ["task-a"]))[0]).toMatch(
      /self-dependency is not allowed/,
    );
    expect(errorsFor((d) => void (d.tasks[1].depends_on = ["task-a", "task-a"]))[0]).toMatch(
      /duplicate dependency id 'task-a'/,
    );
    expect(errorsFor((d) => void (d.tasks[1].depends_on = ["task-ghost"]))[0]).toMatch(
      /dangling reference 'task-ghost'/,
    );
    expect(errorsFor((d) => void (d.tasks[0].depends_on = "task-b" as never))[0]).toMatch(
      /expected an array of task ids/,
    );
  });

  it("enforces label shape and task label references", () => {
    const withLabel = (): WireDocument => {
      const base = parseWorkspace(
        JSON.stringify(
          toWire({ ...workspaceData(), labels: [{ id: "label-bug", name: "Bug", color: "#e5484d" }] }),
        ),
      );
      if (!base.ok) throw new Error("label baseline must parse: " + base.errors.join("; "));
      return JSON.parse(JSON.stringify(base.doc));
    };
    const withLabelErrors = (mutate: (doc: WireDocument) => void): string[] => {
      const doc = withLabel();
      mutate(doc);
      const result = parseWorkspace(JSON.stringify(doc));
      return result.ok ? [] : result.errors;
    };
    // A valid labelled task parses.
    const okDoc = withLabel();
    okDoc.tasks[0].label_ids = ["label-bug"];
    expect(parseWorkspace(JSON.stringify(okDoc)).ok).toBe(true);
    // Label shape rules.
    expect(withLabelErrors((d) => void (d.labels[0].name = "x".repeat(25)))[0]).toBe(
      "labels[0].name: must be at most 24 characters",
    );
    expect(withLabelErrors((d) => void (d.labels[0].color = "e5484d"))[0]).toBe(
      "labels[0].color 'e5484d' has an invalid format",
    );
    expect(withLabelErrors((d) => void (d.labels[0].id = "tag-bug"))[0]).toBe(
      "labels[0].id 'tag-bug' has an invalid format",
    );
    expect(
      withLabelErrors((d) => void d.labels.push({ id: "label-bug", name: "Dup", color: "#111111" })),
    ).toContain("labels[1].id duplicate primary key 'label-bug'");
    // Task -> label references: dangling, duplicate, wrong prefix, wrong type.
    expect(withLabelErrors((d) => void (d.tasks[1].label_ids = ["label-ghost"]))[0]).toMatch(
      /dangling reference 'label-ghost'/,
    );
    expect(
      withLabelErrors((d) => void (d.tasks[0].label_ids = ["label-bug", "label-bug"]))[0],
    ).toMatch(/duplicate label id 'label-bug'/);
    expect(withLabelErrors((d) => void (d.tasks[0].label_ids = ["task-a"]))[0]).toMatch(
      /does not carry the label- id prefix/,
    );
    expect(withLabelErrors((d) => void (d.tasks[0].label_ids = "label-bug" as never))[0]).toMatch(
      /expected an array of label ids/,
    );
    // Label names are unique case-insensitively.
    expect(
      withLabelErrors((d) => void d.labels.push({ id: "label-bug2", name: "bug", color: "#222222" })),
    ).toContain("labels[1].name duplicate label name 'bug' (case-insensitive)");
  });

  it("enforces sub-task rules: self-parent, dangling, cycle", () => {
    expect(errorsFor((d) => void (d.tasks[0].parent_id = "task-a"))[0]).toMatch(
      /self-parent is not allowed/,
    );
    expect(errorsFor((d) => void (d.tasks[0].parent_id = "task-ghost"))[0]).toMatch(
      /dangling reference 'task-ghost'/,
    );
    const errors = errorsFor(
      (d) => {
        d.tasks[0].parent_id = "task-b";
        d.tasks[1].parent_id = "task-a";
      },
    );
    expect(errors.some((error) => error.startsWith("parent cycle:"))).toBe(true);
  });

  it("rejects dependency cycles", () => {
    const errors = errorsFor(
      (d) => {
        d.tasks[0].depends_on = ["task-b"];
        d.tasks[1].depends_on = ["task-a"];
      },
    );
    expect(errors.some((error) => error.startsWith("dependency cycle:"))).toBe(true);
  });

  it("rejects duplicate primary keys", () => {
    expect(errorsFor((d) => void (d.tasks[1].id = "task-a"))[0]).toMatch(
      /duplicate primary key 'task-a'/,
    );
  });

  it("keeps activity references consistent (but allows deleted-tombstones)", () => {
    expect(errorsFor((d) => void (d.activities[0].entity_type = null))[0]).toMatch(
      /entity_type is required for task_created events/,
    );
    const system = errorsFor((d) => {
      d.activities[0].type = "system";
    });
    expect(system).toContain("activities[0].entity_type must be null for system events");
    const dangling = errorsFor((d) => void (d.activities[0].entity_id = "task-ghost"));
    expect(dangling).toContain("activities[0].entity_id dangling reference 'task-ghost'");
    // a *_deleted event may reference an entity that no longer exists
    const tombstone = JSON.parse(JSON.stringify(toWire(workspaceData())));
    tombstone.activities[0] = {
      id: "activity-2",
      type: "task_deleted",
      entity_type: "task",
      entity_id: "task-gone",
      entity_label: "Gone",
      message: "Task “Gone” deleted",
      timestamp: LATER,
    };
    expect(parseWorkspace(JSON.stringify(tombstone)).ok).toBe(true);
  });
});

describe("v1.4 migration (migrate13: the Owner -> Member cutover)", () => {
  /** A valid v1.3 document (the PRE-cutover wire shape - toWire no longer
   *  emits it) with a second legacy person and their owner_created activity,
   *  ready for migration assertions. Jon must exist in owners: the activity's
   *  entity reference has to resolve (or carry a tombstone) or the migrated
   *  file is rejected. */
  function legacyV13(): Record<string, unknown> {
    return {
      schema_version: "1.3",
      exported_at: "2026-11-22T12:00:00Z",
      teams: [
        { id: "team-core", name: "Core", description: "", created_at: NOW, updated_at: NOW },
      ],
      owners: [
        { id: "owner-maya", name: "Maya Chen", team_id: "team-core",
          created_at: NOW, updated_at: LATER, capacity_hours_per_day: 8 },
        { id: "owner-jon", name: "Jon Park", team_id: "team-core",
          created_at: NOW, updated_at: LATER, capacity_hours_per_day: 8 },
      ],
      projects: [
        { id: "project-a", name: "P", description: "", status: "active", progress: 0,
          created_at: NOW, updated_at: NOW },
      ],
      stories: [
        { id: "story-a", name: "S", description: "", progress: 0,
          created_at: NOW, updated_at: NOW },
      ],
      labels: [],
      tasks: [
        { id: "task-a", title: "Task A", description: "", owner_id: "owner-maya",
          project_id: "project-a", story_id: "story-a", parent_id: null, status: "todo",
          priority: "low", due_date: "2026-02-01", depends_on: [], label_ids: [],
          created_at: NOW, updated_at: LATER, status_changed_at: LATER,
          estimated_effort_hours: 8 },
      ],
      task_comments: [
        { id: "comment-a", task_id: "task-a", author_id: "owner-maya", body: "c",
          created_at: NOW, updated_at: NOW },
      ],
      comment_reactions: [
        { id: "reaction-a", comment_id: "comment-a", owner_id: "owner-maya",
          emoji: "👍", created_at: NOW },
      ],
      activities: [
        { id: "activity-1", type: "task_created", entity_type: "task",
          entity_id: "task-a", entity_label: "Task A",
          message: "Task \u201cTask A\u201d created", timestamp: NOW },
        { id: "activity-2", type: "owner_created", entity_type: "owner",
          entity_id: "owner-jon", entity_label: "Jon Park",
          message: "Owner \u201cJon Park\u201d created",
          timestamp: "2026-11-22T14:00:00Z" },
      ],
    };
  }

  it("converts owners to members with single-team membership and safe defaults", () => {
    const result = parseWorkspace(JSON.stringify(legacyV13()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.schema_version).toBe("1.4");
    expect(result.doc.members).toHaveLength(2);
    expect(result.doc.members[0]).toEqual({
      id: "member-maya",
      name: "Maya Chen",
      team_ids: ["team-core"],
      capacity_hours_per_day: 8,
      // Legacy people never carry privileges through an import.
      role: "developer",
      account_id: null,
      created_at: NOW,
      updated_at: LATER,
    });
    expect(result.doc.members[1].id).toBe("member-jon");
  });

  it("adds the workspace block deterministically (byte-stable re-migration)", () => {
    const result = parseWorkspace(JSON.stringify(legacyV13()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The block's timestamps ride on the document's own exported_at - never
    // clock-dependent, so re-importing a migrated file is byte-stable.
    expect(result.doc.workspace).toEqual({
      id: "workspace-legacy",
      name: "BeanBoss",
      assignee_member_id: null,
      created_at: result.doc.exported_at,
      updated_at: result.doc.exported_at,
    });
    // Re-serializing the migrated document and parsing it again must round-trip
    // byte-identically (v1.4 documents pass through the chain untouched).
    const again = parseWorkspace(serializeWorkspace(result.doc));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(serializeWorkspace(again.doc)).toBe(serializeWorkspace(result.doc));
  });

  it("rewrites task assignment, person references and the activity vocabulary", () => {
    const result = parseWorkspace(JSON.stringify(legacyV13()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const doc = result.doc;
    expect(doc.tasks[0].assignee_id).toBe("member-maya");
    expect(doc.task_comments[0].author_id).toBe("member-maya");
    expect(doc.comment_reactions[0].author_id).toBe("member-maya");
    expect(doc.activities[1]).toMatchObject({
      type: "member_created",
      entity_type: "member",
      entity_id: "member-jon",
      // Prose messages are history: the message keeps its original wording.
      message: "Owner “Jon Park” created",
    });
    // The legacy "owners" key is gone.
    expect("owners" in (doc as unknown as Record<string, unknown>)).toBe(false);
  });

  it("accepts an unassigned task (assignee_id null)", () => {
    // A v1.4-native document: the assignee is optional (D5), so null (Unassigned)
    // validates. Legacy files always carried an assignee - owner_id was required.
    const doc = v14Doc();
    doc.tasks[0].assignee_id = null;
    const result = parseWorkspace(JSON.stringify(doc));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.tasks[0].assignee_id).toBeNull();
  });

  it("keeps malformed legacy files malformed (a missing owner key is not invented)", () => {
    // Mirrors the reject_missing_owner fixture: the migration must NOT paper
    // over a broken file - validation rejects the missing key as before.
    const doc = legacyV13();
    delete (doc.tasks as Array<Record<string, unknown>>)[0].owner_id;
    const result = parseWorkspace(JSON.stringify(doc));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toContain("tasks[0].assignee_id: field is required");
    }
  });

  it("enforces v1.4 member/workspace rules", () => {
    expect(errorsFor((d) => void (d.members[0].role = "owner"))[0]).toMatch(
      /expected one of manager, developer/,
    );
    expect(
      errorsFor((d) => void (d.members[0].account_id = "user-1"))[0],
    ).toContain("members[0].account_id 'user-1' has an invalid format");
    expect(
      errorsFor((d) => void (d.members[0].team_ids = "team-core" as never))[0],
    ).toContain("members[0].team_ids: expected an array of team ids");
    // A dangling member team reference.
    expect(
      errorsFor((d) => {
        d.members[0].team_ids = ["team-ghost"];
      })[0],
    ).toMatch(/dangling reference 'team-ghost'/);
    // The workspace assignee must reference a real member.
    expect(
      errorsFor((d) => void (d.workspace.assignee_member_id = "member-ghost"))[0],
    ).toMatch(/dangling reference 'member-ghost'/);
    // A null workspace assignee is VALID (the responsibility is optional) -
    // parse directly; errorsFor is for documents that must fail.
    const nullDoc = v14Doc();
    nullDoc.workspace.assignee_member_id = null;
    expect(parseWorkspace(JSON.stringify(nullDoc)).ok).toBe(true);
  });
});

