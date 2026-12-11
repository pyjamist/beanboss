import { DAY_MS, formatDay, formatDueDate, parseLocalDate, toDateKey } from "./dates";
import type { Member, Task } from "./types";

/** A timeline bar: a task plus its estimated span and actual-progress fill. */
export interface TimelineRow {
  task: Task;
  /** First day of the hollow bar (YYYY-MM-DD). */
  start: string;
  /** Last day of the hollow bar (YYYY-MM-DD) - the task's due date. */
  end: string;
  /** True when a prerequisite is due on/after this task's due date. */
  conflict: boolean;
  /** Hollow bar length in days - the estimate in workdays (>= 1). */
  estDays: number;
  /**
   * 0..1 - the share of the estimate consumed by ACTUAL work so far
   * (done: completion − creation; in-progress/paused: now − creation;
   * todo: 0). Rendered as the right-anchored fill inside the hollow bar.
   */
  fill: number;
}

export interface TimelineModel {
  rows: TimelineRow[];
  /** First day of the visible range (YYYY-MM-DD). */
  rangeStart: string;
  /** Last day of the visible range (YYYY-MM-DD, inclusive). */
  rangeEnd: string;
  /** Number of days in the range (inclusive). */
  dayCount: number;
}

/**
 * E35.1: the fallback workday length in hours - used when a task's assignee is
 * missing (legacy/null assigneeId) or was deleted. Live members always carry
 * `capacityHoursPerDay` (wire v1.3, server default 8).
 */
export const DEFAULT_CAPACITY_HOURS_PER_DAY = 8;
/** One week of padding on each side of the content range. */
export const RANGE_PAD_DAYS = 7;
/** The range is never shorter than four weeks. */
export const MIN_RANGE_DAYS = 28;

function toMillis(key: string): number | null {
  const date = parseLocalDate(key);
  return date ? date.getTime() : null;
}

/** Add (or subtract) calendar days to a YYYY-MM-DD key. */
export function addDaysKey(key: string, days: number): string {
  const ms = toMillis(key);
  return ms === null ? key : toDateKey(new Date(ms + days * DAY_MS));
}

/** Whole days from one YYYY-MM-DD key to another (negative = before). */
export function daysBetween(fromKey: string, toKey: string): number | null {
  const a = toMillis(fromKey);
  const b = toMillis(toKey);
  if (a === null || b === null) return null;
  return Math.round((b - a) / DAY_MS);
}

/** True for Saturday/Sunday keys (weekend grid shading). */
export function isWeekendKey(key: string): boolean {
  const date = parseLocalDate(key);
  if (!date) return false;
  const dow = date.getDay();
  return dow === 0 || dow === 6;
}

/**
 * E35.1: the hollow bar length in workdays. The bar's length IS the
 * estimate: estimated effort in hours divided by the assignee's effective
 * workday, rounded UP to whole days (a 40h estimate at 8h/day is a 5-day
 * bar), never shorter than one day.
 */
export function estimateDays(estimatedEffortHours: number, capacityHoursPerDay: number): number {
  const capacity = capacityHoursPerDay > 0 ? capacityHoursPerDay : DEFAULT_CAPACITY_HOURS_PER_DAY;
  const days = estimatedEffortHours / capacity;
  return Math.max(1, Math.ceil(days - 1e-9));
}

/**
 * E35.1: the task's ACTUAL work duration in (fractional) days.
 * Actual = actual end − actual start, where the start is `createdAt` (the
 * only "work started" signal the model carries) and the end is
 * `statusChangedAt` for done tasks, `nowMs` for in-progress/paused, and
 * nothing at all for todo (no work has started → zero).
 */
export function actualDurationDays(task: Task, nowMs: number = Date.now()): number {
  if (task.status === "todo") return 0;
  const startMs = new Date(task.createdAt).getTime();
  if (Number.isNaN(startMs)) return 0;
  const endMs =
    task.status === "done"
      ? new Date(task.statusChangedAt).getTime()
      : nowMs;
  if (Number.isNaN(endMs)) return 0;
  return Math.max(0, (endMs - startMs) / DAY_MS);
}

/**
 * E36.2: the bar tooltip's ACTUAL date pair, from the same signals the
 * fill uses (actualDurationDays): the actual start is `createdAt` (the only
 * "work started" marker in the model) and the actual end is
 * `statusChangedAt` once done, "in progress" while the task is still open,
 * and nothing at all for todo (no work has started).
 */
export function actualPairText(task: Task): string {
  if (task.status === "todo") return "—";
  const start = formatDay(task.createdAt);
  if (task.status === "done") return `${start} – ${formatDay(task.statusChangedAt)}`;
  return `${start} – in progress`;
}

/**
 * E36.2: the full bar tooltip - planned vs actual, no task name (the row's
 * gutter carries it): "Planned: Dec 1 – Dec 5 · Actual: Dec 2 – in
 * progress". Planned is the rendered bar span (row.start → row.end).
 */
export function barTooltip(row: TimelineRow): string {
  return `Planned: ${formatDueDate(row.start)} – ${formatDueDate(row.end)} · Actual: ${actualPairText(
    row.task,
  )}`;
}

/**
 * E35.1: derive a task's bar. The hollow span ends at the due date and
 * stretches back by the estimate in workdays (see estimateDays), so bar
 * length and shown duration finally agree. `conflict` keeps the backlog
 * signal: a prerequisite due on/after the dependent's due date (the ring,
 * not the geometry - dependency ORDER is the Dependencies view's job).
 */
export function deriveBar(
  task: Task,
  allTasks: Task[],
  capacityHoursPerDay: number,
  nowMs: number = Date.now(),
): { start: string; end: string; conflict: boolean; estDays: number; fill: number } {
  const end = task.dueDate;
  const estDays = estimateDays(task.estimatedEffortHours, capacityHoursPerDay);
  const actualDays = actualDurationDays(task, nowMs);
  const fill = Math.min(1, actualDays / estDays);
  const prereqDues: string[] = [];
  for (const depId of task.dependsOn) {
    const dep = allTasks.find((item) => item.id === depId);
    if (dep) prereqDues.push(dep.dueDate);
  }
  let conflict = false;
  if (prereqDues.length > 0) {
    let latest = prereqDues[0];
    for (const due of prereqDues) {
      if (due > latest) latest = due; // YYYY-MM-DD sorts lexicographically
    }
    conflict = latest >= end;
  }
  return { start: addDaysKey(end, -(estDays - 1)), end, conflict, estDays, fill };
}

/**
 * Build the timeline model for the in-scope tasks. `allTasks` (the whole
 * workspace) resolves prerequisite due dates, which may point outside the
 * scope; `members` supplies each task's workday length (E35.1 - the hollow
 * bar scales from the member's capacityHoursPerDay). `nowMs` is injectable
 * so the in-progress fill is testable. Rows sort by end date, then start.
 */
export function buildTimeline(
  tasks: Task[],
  allTasks: Task[],
  members: Member[] = [],
  nowMs: number = Date.now(),
): TimelineModel {
  const capacityById = new Map<string, number>(members.map((member) => [member.id, member.capacityHoursPerDay]));
  const rows: TimelineRow[] = tasks.map((task) => {
    const capacity =
      task.assigneeId !== null ? (capacityById.get(task.assigneeId) ?? DEFAULT_CAPACITY_HOURS_PER_DAY) : DEFAULT_CAPACITY_HOURS_PER_DAY;
    return { task, ...deriveBar(task, allTasks, capacity, nowMs) };
  });
  rows.sort((a, b) =>
    a.end === b.end ? a.start.localeCompare(b.start) : a.end.localeCompare(b.end)
  );
  if (rows.length === 0) {
    const today = new Date();
    const rangeStart = toDateKey(new Date(today.getTime() - 14 * DAY_MS));
    return {
      rows,
      rangeStart,
      rangeEnd: toDateKey(new Date(today.getTime() + 13 * DAY_MS)),
      dayCount: MIN_RANGE_DAYS,
    };
  }
  let minStart = rows[0].start;
  let maxEnd = rows[0].end;
  for (const row of rows) {
    if (row.start < minStart) minStart = row.start;
    if (row.end > maxEnd) maxEnd = row.end;
  }
  const rangeStart = addDaysKey(minStart, -RANGE_PAD_DAYS);
  let rangeEnd = addDaysKey(maxEnd, RANGE_PAD_DAYS);
  const spanDays = (daysBetween(rangeStart, rangeEnd) ?? 0) + 1;
  if (spanDays < MIN_RANGE_DAYS) {
    rangeEnd = addDaysKey(rangeStart, MIN_RANGE_DAYS - 1);
  }
  return {
    rows,
    rangeStart,
    rangeEnd,
    dayCount: (daysBetween(rangeStart, rangeEnd) ?? 0) + 1,
  };
}

/** 0-based index of a day inside the range, clamped to the range. */
export function dayIndex(key: string, rangeStart: string, dayCount: number): number {
  const n = daysBetween(rangeStart, key);
  if (n === null) return 0;
  return Math.max(0, Math.min(n, dayCount - 1));
}