/**
 * Task-list display preferences (E16.1): which columns are shown, the
 * grouping, the ordering, completed-issue visibility, sub-task nesting, and
 * the list/board view. Pure logic only - the React hook (use-row-display.ts)
 * wraps this in localStorage + state.
 *
 * The defaults reproduce the shipped (E2–E15) row layout exactly, so a
 * first-time user sees no change and the e2e's default-rendering contract
 * holds untouched.
 */

import type { Task } from "./types";

export type DisplayColumnKey =
  | "id"
  | "status"
  | "priority"
  | "assignee"
  | "project"
  | "story"
  | "due"
  | "labels"
  | "timeInStatus"
  | "created"
  | "updated";

export type GroupingKey = "none" | "status" | "priority" | "project" | "story";
export type OrderingKey = "due_asc" | "due_desc";
export type ListViewKey = "list" | "board";

export interface RowDisplay {
  /** Which columns the row renders. */
  columns: Record<DisplayColumnKey, boolean>;
  /** Group rows under section headers (with counts), or leave the flat list. */
  grouping: GroupingKey;
  ordering: OrderingKey;
  /** false = "Hide done": completed tasks are removed from the list. */
  showCompleted: boolean;
  /** true = render sub-tasks as nested indented rows under their parent. */
  showSubTasks: boolean;
  /** The active list representation (board navigates to the Kanban view). */
  view: ListViewKey;
}

export const ROW_DISPLAY_STORAGE_KEY = "beanboss.rowDisplay";

/** Fixed on-screen / menu order of the toggleable columns. */
export const DISPLAY_COLUMN_ORDER: DisplayColumnKey[] = [
  "id",
  "status",
  "priority",
  "assignee",
  "project",
  "story",
  "due",
  "labels",
  "timeInStatus",
  "created",
  "updated",
];

export const DISPLAY_COLUMN_LABELS: Record<DisplayColumnKey, string> = {
  id: "ID",
  status: "Status",
  priority: "Priority",
  assignee: "Assignee",
  project: "Project",
  story: "Story",
  due: "Due date",
  labels: "Labels",
  timeInStatus: "Time in status",
  created: "Created",
  updated: "Updated",
};

export const GROUPING_KEYS: GroupingKey[] = ["none", "status", "priority", "project", "story"];
export const GROUPING_LABELS: Record<GroupingKey, string> = {
  none: "None",
  status: "Status",
  priority: "Priority",
  project: "Project",
  story: "Story",
};

export const ORDERING_KEYS: OrderingKey[] = ["due_asc", "due_desc"];
export const ORDERING_LABELS: Record<OrderingKey, string> = {
  due_asc: "Due date · soonest first",
  due_desc: "Due date · latest first",
};

/**
 * The shipped layout: the columns the row currently renders (id, status,
 * priority, assignee, due, labels, time in status), no grouping, soonest-due
 * ordering, all issues shown, flat (non-nested) rows, list view.
 */
export const DEFAULT_ROW_DISPLAY: RowDisplay = {
  columns: {
    id: true,
    status: true,
    priority: true,
    assignee: true,
    project: false,
    story: false,
    due: true,
    labels: true,
    timeInStatus: true,
    created: false,
    updated: false,
  },
  grouping: "none",
  ordering: "due_asc",
  showCompleted: true,
  showSubTasks: false,
  view: "list",
};

/** A fresh, mutation-safe copy of the defaults (never shares the columns map). */
export function defaultRowDisplay(): RowDisplay {
  return {
    columns: { ...DEFAULT_ROW_DISPLAY.columns },
    grouping: DEFAULT_ROW_DISPLAY.grouping,
    ordering: DEFAULT_ROW_DISPLAY.ordering,
    showCompleted: DEFAULT_ROW_DISPLAY.showCompleted,
    showSubTasks: DEFAULT_ROW_DISPLAY.showSubTasks,
    view: DEFAULT_ROW_DISPLAY.view,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGroupingKey(value: unknown): value is GroupingKey {
  return typeof value === "string" && (GROUPING_KEYS as string[]).includes(value);
}
function isOrderingKey(value: unknown): value is OrderingKey {
  return typeof value === "string" && (ORDERING_KEYS as string[]).includes(value);
}
function isListViewKey(value: unknown): value is ListViewKey {
  return value === "list" || value === "board";
}

/**
 * Merge unknown stored data onto the defaults so a stored shape that is
 * partial, stale, or corrupt never breaks the list: known keys win, unknown
 * keys are dropped, missing/invalid keys fall back to defaults. Always returns
 * a fresh object (it never mutates the input or DEFAULT_ROW_DISPLAY).
 */
export function mergeRowDisplay(stored: unknown): RowDisplay {
  const base = defaultRowDisplay();
  if (!isRecord(stored)) return base;
  const columns = { ...base.columns };
  if (isRecord(stored.columns)) {
    for (const key of DISPLAY_COLUMN_ORDER) {
      const value = stored.columns[key];
      if (typeof value === "boolean") columns[key] = value;
    }
  }
  return {
    columns,
    grouping: isGroupingKey(stored.grouping) ? stored.grouping : base.grouping,
    ordering: isOrderingKey(stored.ordering) ? stored.ordering : base.ordering,
    showCompleted:
      typeof stored.showCompleted === "boolean" ? stored.showCompleted : base.showCompleted,
    showSubTasks: typeof stored.showSubTasks === "boolean" ? stored.showSubTasks : base.showSubTasks,
    view: isListViewKey(stored.view) ? stored.view : base.view,
  };
}

/** Read + merge the stored preference; returns the defaults when absent/unreadable. */
export function loadRowDisplay(storage?: Storage): RowDisplay {
  if (!storage) return defaultRowDisplay();
  try {
    const raw = storage.getItem(ROW_DISPLAY_STORAGE_KEY);
    if (raw === null) return defaultRowDisplay();
    return mergeRowDisplay(JSON.parse(raw));
  } catch {
    return defaultRowDisplay();
  }
}

/** Persist the preference; a storage failure is non-fatal (session-only). */
export function saveRowDisplay(display: RowDisplay, storage?: Storage): void {
  if (!storage) return;
  try {
    storage.setItem(ROW_DISPLAY_STORAGE_KEY, JSON.stringify(display));
  } catch {
    // storage unavailable - the preference still applies for this session
  }
}

/**
 * A row entry in the (possibly nested) task list: the task plus its nesting
 * depth (0 = top-level, 1+ = sub-task).
 */
export interface TaskRowEntry {
  task: Task;
  depth: number;
}

/**
 * Nest sub-tasks under their parents (E16.1 "Show sub-tasks"), preserving the
 * input order (the caller passes the already-sorted, filtered list). Each
 * parent is emitted before its children; children appear in input order; a
 * task whose parent was filtered out is treated as top-level. Pure and
 * deterministic (DFS pre-order), so it is easy to unit-test.
 */
export function nestSubTasks(ordered: Task[]): TaskRowEntry[] {
  const ids = new Set(ordered.map((task) => task.id));
  const children = new Map<string, Task[]>();
  for (const task of ordered) {
    if (task.parentId && ids.has(task.parentId)) {
      const list = children.get(task.parentId) ?? [];
      list.push(task);
      children.set(task.parentId, list);
    }
  }
  const out: TaskRowEntry[] = [];
  const visit = (task: Task, depth: number): void => {
    out.push({ task, depth });
    for (const child of children.get(task.id) ?? []) visit(child, depth + 1);
  };
  for (const task of ordered) {
    if (!task.parentId || !ids.has(task.parentId)) visit(task, 0);
  }
  return out;
}

