import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROW_DISPLAY,
  DISPLAY_COLUMN_ORDER,
  GROUPING_KEYS,
  ORDERING_KEYS,
  ROW_DISPLAY_STORAGE_KEY,
  defaultRowDisplay,
  loadRowDisplay,
  mergeRowDisplay,
  nestSubTasks,
  saveRowDisplay,
  type DisplayColumnKey,
  type RowDisplay,
} from "./row-display";
import type { Task } from "./types";

/** A minimal task for nesting tests (only id/parentId matter here). */
function mkTask(id: string, parentId: string | null = null): Task {
  return {
    id,
    title: id,
    description: "",
    projectId: "project-a",
    assigneeId: null,
    storyId: "story-a",
    parentId,
    dependsOn: [],
    labelIds: [],
    status: "todo",
    priority: "medium",
    dueDate: "2026-01-01",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    statusChangedAt: "2026-01-01T00:00:00.000Z",
    estimatedEffortHours: 8,
  };
}

/** A tiny in-memory Storage for deterministic load/save tests. */
function fakeStorage(initial: Record<string, string> = {}): Storage {
  let store: Record<string, string> = { ...initial };
  return {
    getItem: (key) => (key in store ? store[key] : null),
    setItem: (key, value) => {
      store[key] = String(value);
    },
    removeItem: (key) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
    key: (index) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
}

describe("defaultRowDisplay", () => {
  it("returns a fresh object that does not share the columns map", () => {
    const a = defaultRowDisplay();
    const b = defaultRowDisplay();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a.columns).not.toBe(b.columns);
    // Mutating a returned copy must not leak into the shared default.
    a.columns.id = false;
    expect(DEFAULT_ROW_DISPLAY.columns.id).toBe(true);
  });

  it("matches the shipped layout: the currently-rendered columns are on, the rest off", () => {
    const on: DisplayColumnKey[] = ["id", "status", "priority", "assignee", "due", "labels", "timeInStatus"];
    const off: DisplayColumnKey[] = ["project", "story", "created", "updated"];
    for (const key of on) expect(a_key(key)).toBe(true);
    for (const key of off) expect(a_key(key)).toBe(false);
    function a_key(key: DisplayColumnKey) {
      return DEFAULT_ROW_DISPLAY.columns[key];
    }
  });

  it("covers exactly the documented column set", () => {
    expect(DISPLAY_COLUMN_ORDER).toHaveLength(11);
    expect(GROUPING_KEYS).toEqual(["none", "status", "priority", "project", "story"]);
    expect(ORDERING_KEYS).toEqual(["due_asc", "due_desc"]);
  });
});

describe("mergeRowDisplay", () => {
  it("returns the defaults for non-object / array / null input", () => {
    for (const value of [undefined, null, 42, "x", [], 0, true]) {
      expect(mergeRowDisplay(value)).toEqual(defaultRowDisplay());
    }
  });

  it("applies known boolean columns and keeps defaults for the rest", () => {
    const merged = mergeRowDisplay({ columns: { project: true, story: true, id: false } });
    expect(merged.columns.project).toBe(true);
    expect(merged.columns.story).toBe(true);
    expect(merged.columns.id).toBe(false);
    expect(merged.columns.assignee).toBe(true); // untouched -> default
  });

  it("ignores unknown column keys and non-boolean column values", () => {
    const merged = mergeRowDisplay({
      columns: { bogus: true, id: "yes" as unknown as boolean, project: null as unknown as boolean },
    });
    expect(merged.columns.id).toBe(true); // "yes" is not a boolean -> default
    expect(merged.columns.project).toBe(false); // null -> default
    expect((merged.columns as Record<string, unknown>).bogus).toBeUndefined();
  });

  it("validates grouping, ordering, view, and the boolean flags", () => {
    const good = mergeRowDisplay({
      grouping: "priority",
      ordering: "due_desc",
      view: "board",
      showCompleted: false,
      showSubTasks: true,
    });
    expect(good.grouping).toBe("priority");
    expect(good.ordering).toBe("due_desc");
    expect(good.view).toBe("board");
    expect(good.showCompleted).toBe(false);
    expect(good.showSubTasks).toBe(true);

    const bad = mergeRowDisplay({
      grouping: "labels",
      ordering: "title_asc",
      view: "map",
      showCompleted: "yes",
      showSubTasks: 1,
    });
    expect(bad.grouping).toBe("none");
    expect(bad.ordering).toBe("due_asc");
    expect(bad.view).toBe("list");
    expect(bad.showCompleted).toBe(true);
    expect(bad.showSubTasks).toBe(false);
  });
});

describe("loadRowDisplay / saveRowDisplay", () => {
  it("returns the defaults when no storage or no stored value", () => {
    expect(loadRowDisplay(undefined)).toEqual(defaultRowDisplay());
    expect(loadRowDisplay(fakeStorage())).toEqual(defaultRowDisplay());
  });

  it("round-trips a full preference", () => {
    const storage = fakeStorage();
    const display: RowDisplay = {
      columns: {
        id: true,
        status: false,
        priority: true,
        assignee: false,
        project: true,
        story: false,
        due: true,
        labels: false,
        timeInStatus: false,
        created: true,
        updated: true,
      },
      grouping: "story",
      ordering: "due_desc",
      showCompleted: false,
      showSubTasks: true,
      view: "board",
    };
    saveRowDisplay(display, storage);
    expect(storage.getItem(ROW_DISPLAY_STORAGE_KEY)).not.toBeNull();
    expect(loadRowDisplay(storage)).toEqual(display);
  });

  it("recovers from corrupt JSON by returning the defaults", () => {
    const storage = fakeStorage({ [ROW_DISPLAY_STORAGE_KEY]: "{not json" });
    expect(loadRowDisplay(storage)).toEqual(defaultRowDisplay());
  });

  it("heals a partial stored value (a new column added in a later release)", () => {
    const storage = fakeStorage({
      [ROW_DISPLAY_STORAGE_KEY]: JSON.stringify({ columns: { project: true }, grouping: "status" }),
    });
    const loaded = loadRowDisplay(storage);
    expect(loaded.columns.project).toBe(true);
    expect(loaded.columns.id).toBe(true); // filled from the default
    expect(loaded.grouping).toBe("status");
    expect(loaded.view).toBe("list"); // filled from the default
  });

  it("is a no-op when no storage is supplied", () => {
    expect(() => saveRowDisplay(defaultRowDisplay(), undefined)).not.toThrow();
  });
});

describe("nestSubTasks", () => {
  it("keeps a flat list at depth 0 in input order", () => {
    const rows = nestSubTasks([mkTask("a"), mkTask("b"), mkTask("c")]);
    expect(rows.map((r) => r.task.id)).toEqual(["a", "b", "c"]);
    expect(rows.every((r) => r.depth === 0)).toBe(true);
  });

  it("emits each parent before its children, indented", () => {
    const rows = nestSubTasks([mkTask("parent"), mkTask("child", "parent")]);
    expect(rows.map((r) => [r.task.id, r.depth])).toEqual([
      ["parent", 0],
      ["child", 1],
    ]);
  });

  it("nests to arbitrary depth", () => {
    const rows = nestSubTasks([
      mkTask("p"),
      mkTask("c", "p"),
      mkTask("g", "c"),
      mkTask("sibling", "p"),
    ]);
    expect(rows.map((r) => [r.task.id, r.depth])).toEqual([
      ["p", 0],
      ["c", 1],
      ["g", 2],
      ["sibling", 1],
    ]);
  });

  it("treats a child whose parent was filtered out as top-level", () => {
    const rows = nestSubTasks([mkTask("orphan", "missing-parent")]);
    expect(rows.map((r) => [r.task.id, r.depth])).toEqual([["orphan", 0]]);
  });

  it("preserves sibling order from the input", () => {
    const rows = nestSubTasks([
      mkTask("p"),
      mkTask("c2", "p"),
      mkTask("c1", "p"),
    ]);
    expect(rows.map((r) => r.task.id)).toEqual(["p", "c2", "c1"]);
  });
});

