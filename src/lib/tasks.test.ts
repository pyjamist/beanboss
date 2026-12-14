import { describe, expect, it } from "vitest";
import { isoDateFromNow } from "./dates";
import { displayKey, taskDisplayKey } from "./ids";
import {
  PRIORITY_RANK,
  PRIORITY_TONE,
  PRIORITY_TONE_CLASS,
  PRIORITY_TONE_ICON_CLASS,
  boardColumnOrder,
  blockingDependencies,
  blockingDependencyTitles,
  canMarkDone,
  cycleViolation,
  dueInfo,
  hasUnfulfilledTestMetrics,
  isTechnicalStoryName,
  isTechnicalTask,
  missingTechSections,
  sortByDueThenPriority,
  taskMatchesQuery,
  TECH_SECTION_LABELS,
  validateTaskDraft,
  type PriorityTone,
} from "./tasks";
import type { Story, Task, TaskInput } from "./types";

const NOW = "2026-11-22T12:00:00Z";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-a",
    title: "A",
    description: "",
    projectId: "project-a",
    assigneeId: "member-a",
    storyId: "story-a",
    parentId: null,
    dependsOn: [],
    labelIds: [],
    status: "todo",
    priority: "high",
    dueDate: "2026-12-01",
    createdAt: NOW,
    updatedAt: NOW,
    statusChangedAt: NOW,
    estimatedEffortHours: 8,
    ...overrides,
  };
}

function story(id: string, name: string): Story {
  return { id, name, description: "", progress: 0, createdAt: NOW, updatedAt: NOW };
}

describe("PRIORITY_RANK / sortByDueThenPriority", () => {
  it("ranks high above medium above low", () => {
    expect(PRIORITY_RANK.high).toBeLessThan(PRIORITY_RANK.medium);
    expect(PRIORITY_RANK.medium).toBeLessThan(PRIORITY_RANK.low);
  });

  it("sorts by due date, then priority, then title", () => {
    const a = task({ id: "task-a", title: "Alpha", dueDate: "2026-12-05", priority: "medium" });
    const b = task({ id: "task-b", title: "Beta", dueDate: "2026-12-01", priority: "low" });
    const c = task({ id: "task-c", title: "Gamma", dueDate: "2026-12-05", priority: "high" });
    const d = task({ id: "task-d", title: "Delta", dueDate: "2026-12-05", priority: "medium" });
    expect([a, b, c, d].sort(sortByDueThenPriority).map((t) => t.id)).toEqual([
      "task-b",
      "task-c",
      "task-a",
      "task-d",
    ]);
  });

  it("breaks ties on identical due date and priority by title", () => {
    const x = task({ id: "task-x", title: "Zulu" });
    const y = task({ id: "task-y", title: "Alpha" });
    expect([x, y].sort(sortByDueThenPriority).map((t) => t.id)).toEqual(["task-y", "task-x"]);
  });
});

describe("blockingDependencies / canMarkDone", () => {
  it("lists only the prerequisites that are not yet Done", () => {
    const a = task({ id: "task-a", status: "todo" });
    const b = task({ id: "task-b", status: "done" });
    const c = task({ id: "task-c", status: "in_progress", dependsOn: ["task-a", "task-b"] });
    expect(blockingDependencies(c, [a, b, c]).map((t) => t.id)).toEqual(["task-a"]);
  });

  it("never blocks a Done task", () => {
    const a = task({ id: "task-a", status: "todo" });
    const c = task({ id: "task-c", status: "done", dependsOn: ["task-a"] });
    expect(blockingDependencies(c, [a, c])).toEqual([]);
    expect(canMarkDone(c, [a, c])).toBe(true);
  });

  it("ignores unknown dependency ids", () => {
    const c = task({ id: "task-c", dependsOn: ["task-missing"] });
    expect(blockingDependencies(c, [c])).toEqual([]);
  });

  it("canMarkDone flips when the last prerequisite completes", () => {
    const open = task({ id: "task-a" });
    const done = task({ id: "task-a", status: "done" });
    const c = task({ id: "task-c", dependsOn: ["task-a"] });
    expect(canMarkDone(c, [open, c])).toBe(false);
    expect(canMarkDone(c, [done, c])).toBe(true);
  });

  it("reports the blocking titles for user-facing notices", () => {
    const a = task({ id: "task-a", title: "First" });
    const b = task({ id: "task-b", title: "Second", status: "done" });
    const c = task({ id: "task-c", dependsOn: ["task-a", "task-b"] });
    expect(blockingDependencyTitles(c, [a, b, c])).toEqual(["First"]);
  });
});

describe("cycleViolation", () => {
  it("accepts an acyclic proposal", () => {
    const a = task({ id: "task-a" });
    const b = task({ id: "task-b", dependsOn: ["task-a"] });
    const c = task({ id: "task-c", dependsOn: ["task-b"] });
    expect(cycleViolation("task-c", ["task-a", "task-b"], [a, b, c])).toBeNull();
  });

  it("detects a direct cycle", () => {
    const a = task({ id: "task-a", dependsOn: ["task-b"] });
    const b = task({ id: "task-b" });
    expect(cycleViolation("task-b", ["task-a"], [a, b])).toBe("task-a");
  });

  it("detects a transitive cycle through a longer chain", () => {
    const a = task({ id: "task-a" });
    const b = task({ id: "task-b", dependsOn: ["task-a"] });
    const c = task({ id: "task-c", dependsOn: ["task-b"] });
    expect(cycleViolation("task-a", ["task-c"], [a, b, c])).toBe("task-c");
  });

  it("flags a proposed self-dependency", () => {
    const a = task({ id: "task-a" });
    expect(cycleViolation("task-a", ["task-a"], [a])).toBe("task-a");
  });

  it("ignores unknown ids and duplicate proposals", () => {
    const a = task({ id: "task-a" });
    const b = task({ id: "task-b", dependsOn: ["task-a"] });
    expect(cycleViolation("task-b", ["task-missing", "task-a", "task-a"], [a, b])).toBeNull();
  });
});

describe("technical task rules", () => {
  const tech = story("story-tech", "Tech Enablements");
  const feature = story("story-feat", "Workspace ergonomics");

  it("detects technical stories by name", () => {
    expect(isTechnicalStoryName("Tech Enablements")).toBe(true);
    expect(isTechnicalStoryName("Enablement work")).toBe(true);
    expect(isTechnicalStoryName("workspace-tech")).toBe(true);
    expect(isTechnicalStoryName("Workspace ergonomics")).toBe(false);
    expect(isTechnicalStoryName("Data layer")).toBe(false);
  });

  it("a task is technical only when its linked story is", () => {
    expect(isTechnicalTask("story-tech", [tech, feature])).toBe(true);
    expect(isTechnicalTask("story-feat", [tech, feature])).toBe(false);
    expect(isTechnicalTask(null, [tech])).toBe(false);
    expect(isTechnicalTask("story-missing", [tech])).toBe(false);
  });

  it("missingTechSections flags each absent label (case-insensitive)", () => {
    expect(missingTechSections("")).toEqual([...TECH_SECTION_LABELS]);
    expect(missingTechSections("   \n  ")).toEqual([...TECH_SECTION_LABELS]);
    expect(
      missingTechSections("Definition of done: X. Acceptance Criteria: Y. Test coverage: Z."),
    ).toEqual([]);
    expect(missingTechSections("Definition of done: X. Test coverage: Z.")).toEqual([
      "Acceptance Criteria",
    ]);
    expect(missingTechSections("definition of done / acceptance criteria / test coverage")).toEqual([]);
  });

  it("hasUnfulfilledTestMetrics recognizes the placeholder only", () => {
    expect(hasUnfulfilledTestMetrics("Test coverage: update metrics before marking Done")).toBe(true);
    expect(hasUnfulfilledTestMetrics("Test coverage: Before marking done — 33/33 tests pass")).toBe(true);
    expect(hasUnfulfilledTestMetrics("Test coverage: 33/33 tests passed")).toBe(false);
    expect(hasUnfulfilledTestMetrics("")).toBe(false);
  });
});

describe("dueInfo", () => {
  it("reports overdue tasks (singular and plural)", () => {
    expect(dueInfo(task({ dueDate: isoDateFromNow(-1) })).text).toBe("Overdue by 1 day");
    const info = dueInfo(task({ dueDate: isoDateFromNow(-9) }));
    expect(info.text).toBe("Overdue by 9 days");
    expect(info.tone).toBe("danger");
  });

  it("reports today and tomorrow as warnings", () => {
    expect(dueInfo(task({ dueDate: isoDateFromNow(0) })).text).toBe("Due today");
    expect(dueInfo(task({ dueDate: isoDateFromNow(1) })).text).toBe("Due tomorrow");
    expect(dueInfo(task({ dueDate: isoDateFromNow(0) })).tone).toBe("warning");
  });

  it("reports future dates normally", () => {
    const info = dueInfo(task({ dueDate: isoDateFromNow(3) }));
    expect(info.tone).toBe("normal");
    expect(info.text).toMatch(/^Due /);
  });

  it("reports Done tasks as 'Was due'", () => {
    const info = dueInfo(task({ status: "done", dueDate: "2026-12-01" }));
    expect(info.tone).toBe("muted");
    expect(info.text).toMatch(/^Was due /);
  });

  it("reports invalid due dates", () => {
    expect(dueInfo(task({ dueDate: "not-a-date" }))).toEqual({
      text: "No valid due date",
      tone: "muted",
    });
  });
});

describe("taskMatchesQuery", () => {
  it("matches everything on an empty or whitespace query", () => {
    const t = task();
    expect(taskMatchesQuery(t, "")).toBe(true);
    expect(taskMatchesQuery(t, "   ")).toBe(true);
  });

  it("matches on the title, case-insensitively", () => {
    const t = task({ title: "Ship the Gantt board" });
    expect(taskMatchesQuery(t, "gantt")).toBe(true);
    expect(taskMatchesQuery(t, "SHIP")).toBe(true);
    expect(taskMatchesQuery(t, "nope")).toBe(false);
  });

  it("matches on the BB-… key, case-insensitively", () => {
    const t = task({ id: "task-abcdef", title: "Unrelated title" });
    expect(displayKey(t.id, "BB")).toBe("BB-ABCDEF");
    expect(taskMatchesQuery(t, "bb-abc")).toBe(true);
    expect(taskMatchesQuery(t, "ABCDEF")).toBe(true);
    expect(taskMatchesQuery(t, "bb-xyz")).toBe(false);
  });

  it("matches on the namespace key for task-kwb- ids", () => {
    const t = task({ id: "task-kwb-ur1-base-template", title: "Unrelated title" });
    expect(taskDisplayKey(t.id)).toBe("KWB-MPLATE");
    expect(taskMatchesQuery(t, "kwb-mplate")).toBe(true);
    expect(taskMatchesQuery(t, "bb-mplate")).toBe(false);
  });
});

function draft(overrides: Partial<TaskInput> = {}): TaskInput {
  return {
    title: "New task",
    description: "",
    status: "todo",
    priority: "medium",
    dueDate: "2027-01-15",
    estimatedEffortHours: 8,
    projectId: "project-a",
    assigneeId: "member-a",
    storyId: "story-a",
    dependsOn: [],
    labelIds: [],
    ...overrides,
  };
}

describe("validateTaskDraft (shared quick-create / definition validation)", () => {
  it("accepts a valid new draft", () => {
    expect(validateTaskDraft(draft(), { task: null, stories: [], tasks: [] })).toEqual({});
  });

  it("requires a title and enforces its length cap", () => {
    const create: { task: Task | null; stories: Story[]; tasks: Task[] } = {
      task: null,
      stories: [],
      tasks: [],
    };
    expect(validateTaskDraft(draft({ title: "   " }), create).title).toBe(
      "A title is required.",
    );
    expect(validateTaskDraft(draft({ title: "x".repeat(121) }), create).title).toBe(
      "Keep the title under 120 characters.",
    );
  });

  it("blocks past due dates on create but not on edit", () => {
    const create: { task: Task | null; stories: Story[]; tasks: Task[] } = {
      task: null,
      stories: [],
      tasks: [],
    };
    const editing = { ...create, task: task() };
    expect(validateTaskDraft(draft({ dueDate: "2020-01-01" }), create).dueDate).toBe(
      "New tasks need a due date of today or later.",
    );
    expect(validateTaskDraft(draft({ dueDate: "" }), create).dueDate).toBe(
      "A due date is required.",
    );
    expect(validateTaskDraft(draft({ dueDate: "2020-01-01" }), editing).dueDate).toBeUndefined();
  });

  it("allows an unassigned task (wire v1.4, D5)", () => {
    expect(
      validateTaskDraft(draft({ assigneeId: null }), { task: null, stories: [], tasks: [] }),
    ).toEqual({});
  });

  it("enforces the technical-task 3-section rule by story", () => {
    const tech = story("story-tech", "Tech Enablements");
    const ctx = { task: null, stories: [tech], tasks: [] as Task[] };
    const allMissing = validateTaskDraft(draft({ storyId: "story-tech" }), ctx).description;
    expect(allMissing).toBe(
      "Technical tasks need a description with a Definition of done, Acceptance Criteria, and Test coverage.",
    );
    const partial = validateTaskDraft(
      draft({
        storyId: "story-tech",
        description: "Definition of done: x\n\nAcceptance Criteria: y",
      }),
      ctx,
    ).description;
    expect(partial).toBe(`Technical task definitions are missing: ${TECH_SECTION_LABELS[2]}.`);
    const complete = validateTaskDraft(
      draft({
        storyId: "story-tech",
        description:
          "Definition of done: x\n\nAcceptance Criteria: y\n\nTest coverage: z",
      }),
      ctx,
    );
    expect(complete.description).toBeUndefined();
    // A non-technical story with an empty description is fine.
    expect(
      validateTaskDraft(draft(), {
        task: null,
        stories: [story("story-plain", "Platform")],
        tasks: [],
      }).description,
    ).toBeUndefined();
  });

  it("rejects self-dependencies and dependency loops on edit", () => {
    const a = task({ id: "task-a", title: "A", dependsOn: ["task-b"] });
    const b = task({ id: "task-b", title: "B", dependsOn: ["task-a"] });
    const ctx = { task: a, stories: [] as Story[], tasks: [a, b] };
    expect(validateTaskDraft(draft({ dependsOn: ["task-a"] }), ctx).dependsOn).toBe(
      "A task cannot be a prerequisite of itself.",
    );
    expect(validateTaskDraft(draft({ dependsOn: ["task-b"] }), ctx).dependsOn).toBe(
      "That would create a dependency loop with “B”.",
    );
    // No loop: depending on an unrelated task is fine.
    const c = task({ id: "task-c", title: "C" });
    expect(validateTaskDraft(draft({ dependsOn: ["task-c"] }), ctx).dependsOn).toBeUndefined();
  });

  it("caps the description at 2000 characters", () => {
    expect(
      validateTaskDraft(draft({ description: "y".repeat(2001) }), {
        task: null,
        stories: [],
        tasks: [],
      }).description,
    ).toBe("Keep the description under 2000 characters.");
  });
});

describe("priority chip tones (E36.2)", () => {
  it("maps the three priorities to three distinct hues", () => {
    const tones = [PRIORITY_TONE.low, PRIORITY_TONE.medium, PRIORITY_TONE.high];
    expect(new Set(tones).size).toBe(3);
    expect(new Set(tones.map((tone) => PRIORITY_TONE_CLASS[tone])).size).toBe(3);
    expect(new Set(tones.map((tone) => PRIORITY_TONE_ICON_CLASS[tone])).size).toBe(3);
  });

  it("tints the chip surface and colors the glyph with the same hue", () => {
    for (const tone of Object.keys(PRIORITY_TONE_CLASS) as PriorityTone[]) {
      expect(PRIORITY_TONE_CLASS[tone]).toContain(tone);
      expect(PRIORITY_TONE_ICON_CLASS[tone]).toContain(tone);
    }
  });
});

describe("boardColumnOrder (E37.1)", () => {
  const done = (id: string, completedAt: string) =>
    task({
      id,
      title: id,
      status: "done",
      createdAt: "2026-11-01T00:00:00Z",
      statusChangedAt: completedAt,
    });

  it("orders the Done column by completion date, latest on top", () => {
    const oldest = done("t-old", "2026-12-01T09:00:00Z");
    const middle = done("t-mid", "2026-12-03T12:00:00Z");
    const newest = done("t-new", "2026-12-05T17:00:00Z");
    const ordered = boardColumnOrder([oldest, middle, newest], "done");
    expect(ordered.map((t) => t.id)).toEqual(["t-new", "t-mid", "t-old"]);
  });

  it("falls back to createdAt when statusChangedAt is missing", () => {
    const a = task({ id: "a", status: "done", createdAt: "2026-12-01T00:00:00Z", statusChangedAt: "" });
    const b = task({ id: "b", status: "done", createdAt: "2026-12-04T00:00:00Z", statusChangedAt: "" });
    expect(boardColumnOrder([a, b], "done").map((t) => t.id)).toEqual(["b", "a"]);
  });

  it("keeps the input order for every non-done column", () => {
    const a = task({ id: "a", status: "in_progress" });
    const b = task({ id: "b", status: "in_progress" });
    const c = task({ id: "c", status: "in_progress" });
    expect(boardColumnOrder([a, b, c], "in_progress").map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  it("does not mutate the input array", () => {
    const input = [done("x", "2026-12-01T00:00:00Z"), done("y", "2026-12-02T00:00:00Z")];
    const snapshot = input.map((t) => t.id);
    boardColumnOrder(input, "done");
    expect(input.map((t) => t.id)).toEqual(snapshot);
  });
});

