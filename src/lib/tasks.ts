import { daysUntil, formatDueDate, isoDateFromNow, parseLocalDate } from "./dates";
import { validateEffortHours } from "./entities";
import { taskDisplayKey } from "./ids";
import type { Story, Task, TaskInput, TaskPriority, TaskStatus } from "./types";

export const PRIORITY_RANK: Record<TaskPriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/** Sort by due date (ascending), then priority (high first), then title. */
export function sortByDueThenPriority(a: Task, b: Task): number {
  if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
  if (PRIORITY_RANK[a.priority] !== PRIORITY_RANK[b.priority]) {
    return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  }
  return a.title.localeCompare(b.title);
}

/**
 * E37.1: the Kanban Done column lists the most recently completed tasks on
 * top - the completion instant is `statusChangedAt` (server-owned, set when
 * the task reached done), with `createdAt` as a fallback for any row missing
 * it. Every other column keeps its input (store) order. Returns a new array;
 * never mutates the input.
 */
export function boardColumnOrder(tasks: Task[], status: TaskStatus): Task[] {
  if (status !== "done") return tasks;
  return [...tasks].sort((a, b) =>
    (b.statusChangedAt || b.createdAt).localeCompare(a.statusChangedAt || a.createdAt),
  );
}

export type DueTone = "danger" | "warning" | "normal" | "muted";

export const DUE_TONE_CLASS: Record<DueTone, string> = {
  danger: "text-danger",
  warning: "text-warning",
  normal: "text-tx2",
  muted: "text-tx3",
};

/**
 * E36.2: the timeline row's priority chip - three distinct hues
 * (low = info, medium = warning, high = danger). The chip carries the hue as
 * a tinted surface + a colored glyph; the LABEL stays neutral text (the
 * status-icon precedent: "only the icon carries the hue"), which keeps the
 * 10px label at AA on both themes' tints. Tinted bg per theme pair:
 * info/warning/danger at 15% over bg-bg measure ≥5.8:1 (dark) and the
 * neutral label ≥12:1 (light) on the tint.
 */
export type PriorityTone = "info" | "warning" | "danger";

export const PRIORITY_TONE: Record<TaskPriority, PriorityTone> = {
  low: "info",
  medium: "warning",
  high: "danger",
};

export const PRIORITY_TONE_CLASS: Record<PriorityTone, string> = {
  info: "bg-info/15",
  warning: "bg-warning/15",
  danger: "bg-danger/15",
};

export const PRIORITY_TONE_ICON_CLASS: Record<PriorityTone, string> = {
  info: "text-info",
  warning: "text-warning",
  danger: "text-danger",
};

export interface DueInfo {
  text: string;
  tone: DueTone;
}

/** Human-friendly due text for a task, accounting for overdue and completed states. */
export function dueInfo(task: Task): DueInfo {
  const days = daysUntil(task.dueDate);
  if (days === null) return { text: "No valid due date", tone: "muted" };
  if (task.status === "done") {
    return { text: `Was due ${formatDueDate(task.dueDate)}`, tone: "muted" };
  }
  if (days < 0) {
    return {
      text: days === -1 ? "Overdue by 1 day" : `Overdue by ${Math.abs(days)} days`,
      tone: "danger",
    };
  }
  if (days === 0) return { text: "Due today", tone: "warning" };
  if (days === 1) return { text: "Due tomorrow", tone: "warning" };
  return { text: `Due ${formatDueDate(task.dueDate)}`, tone: "normal" };
}

/**
 * Prerequisites of a task that are not yet Done - i.e. what currently blocks
 * the task from being completed. Done tasks are never considered blocked.
 */
export function blockingDependencies(task: Task, tasks: Task[]): Task[] {
  if (task.status === "done" || task.dependsOn.length === 0) return [];
  const byId = new Map(tasks.map((item) => [item.id, item]));
  const missing: Task[] = [];
  for (const depId of task.dependsOn) {
    const dep = byId.get(depId);
    if (dep && dep.status !== "done") missing.push(dep);
  }
  return missing;
}

/** A task may be marked Done only when every prerequisite is Done. */
export function canMarkDone(task: Task, tasks: Task[]): boolean {
  return blockingDependencies(task, tasks).length === 0;
}

/** Titles of the prerequisites blocking a task - used for user-facing notices. */
export function blockingDependencyTitles(task: Task, tasks: Task[]): string[] {
  return blockingDependencies(task, tasks).map((dependency) => dependency.title);
}

/**
 * Cycle check for proposed dependencies: returns the id of the first
 * proposed dependency that (transitively) depends on `taskId` - making it a
 * prerequisite of this task would create a cycle. Returns null when the
 * proposed set is cycle-free. Unknown ids are ignored (validated elsewhere).
 */
export function cycleViolation(taskId: string, proposed: string[], tasks: Task[]): string | null {
  const byId = new Map(tasks.map((item) => [item.id, item]));
  const depsOf = (id: string): string[] =>
    id === taskId ? proposed : (byId.get(id)?.dependsOn ?? []);
  const unique = [...new Set(proposed)];
  const seen = new Set<string>();
  const stack = [...unique];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    if (current === taskId) return unique[0] ?? null;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of depsOf(current)) stack.push(next);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Technical-task definition rules (see AGENTS.md "Task conventions").
//
// A task is "technical" when it is grouped under a technical story - one whose
// name signals enablement work (e.g. "Tech Enablements"). Technical tasks must
// carry a full structured definition and may not be marked Done until their
// Test coverage section records the actual metrics.
// ---------------------------------------------------------------------------

const TECH_STORY_PATTERN = /tech|enablement/i;

/** True when a story name marks it as a technical / enablement story. */
export function isTechnicalStoryName(name: string): boolean {
  return TECH_STORY_PATTERN.test(name);
}

/** A task is technical when it is grouped under a technical story. */
export function isTechnicalTask(storyId: string | null, stories: Story[]): boolean {
  if (storyId === null) return false;
  const story = stories.find((item) => item.id === storyId);
  return story !== undefined && isTechnicalStoryName(story.name);
}

/** The three section labels every technical task definition must contain. */
export const TECH_SECTION_LABELS = [
  "Definition of done",
  "Acceptance Criteria",
  "Test coverage",
] as const;

/**
 * Which required section labels a technical task description is missing. An
 * empty description is missing all three.
 */
export function missingTechSections(description: string): string[] {
  const text = description.trim();
  if (text.length === 0) return [...TECH_SECTION_LABELS];
  const lower = text.toLowerCase();
  return TECH_SECTION_LABELS.filter((label) => !lower.includes(label.toLowerCase()));
}

/**
 * Placeholder left in a technical task's Test coverage until the actual test
 * metrics are recorded. While present, the task is not ready to be Done.
 */
export const UNFULFILLED_METRICS_MARKER = "before marking done";

/** True while a technical task's Test coverage still carries the placeholder. */
export function hasUnfulfilledTestMetrics(description: string): boolean {
  return description.toLowerCase().includes(UNFULFILLED_METRICS_MARKER);
}

/**
 * View search match for the board/planning views (E9.1): a task matches when
 * its title or its namespace key contains the query (case-insensitive). An empty
 * or whitespace-only query matches everything. The Tasks list keeps its own
 * broader match (title, description, key, assignee).
 */
export function taskMatchesQuery(task: Task, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return (
    task.title.toLowerCase().includes(q) ||
    taskDisplayKey(task.id).toLowerCase().includes(q)
  );
}

export const TASK_TITLE_MAX = 120;
export const TASK_DESCRIPTION_MAX = 2000;

export interface TaskFieldErrors {
  title?: string;
  description?: string;
  dueDate?: string;
  /** Required links (wire v1.2): backstops for the no-"None" selects. */
  projectId?: string;
  storyId?: string;
  dependsOn?: string;
  /** Estimated effort (wire v1.3): hours > 0. */
  estimatedEffortHours?: string;
}

export interface TaskDraftContext {
  /** The task being edited, or null when creating (new tasks may not be
   *  due in the past). */
  task: Task | null;
  /** All stories, for the technical-task 3-section rule. */
  stories: Story[];
  /** All tasks, for dependency self/cycle checks (edit mode). */
  tasks: Task[];
}

/**
 * The one validation path for task drafts (E11.3): shared verbatim by the
 * quick-create modal (create) and the definition page (edit), so both
 * surfaces enforce identical rules and identical pinned error strings -
 * "A title is required.", "New tasks need a due date of today or later.",
 * "Technical tasks need a description with a Definition of done, Acceptance
 * Criteria, and Test coverage.", and the dependency loop message.
 * (The assignee requirement was DROPPED with wire v1.4 / D5: the assignee is
 * optional - Unassigned is a first-class state - so "Choose the owner
 * responsible for this task." no longer exists.)
 */
export function validateTaskDraft(input: TaskInput, ctx: TaskDraftContext): TaskFieldErrors {
  const { task, stories, tasks } = ctx;
  const next: TaskFieldErrors = {};
  const trimmedTitle = input.title.trim();
  if (trimmedTitle.length === 0) {
    next.title = "A title is required.";
  } else if (trimmedTitle.length > TASK_TITLE_MAX) {
    next.title = `Keep the title under ${TASK_TITLE_MAX} characters.`;
  }
  if (input.dueDate.length === 0) {
    next.dueDate = "A due date is required.";
  } else if (parseLocalDate(input.dueDate) === null) {
    next.dueDate = "Enter a valid due date.";
  } else if (!task && input.dueDate < isoDateFromNow(0)) {
    next.dueDate = "New tasks need a due date of today or later.";
  }
  if (input.description.length > TASK_DESCRIPTION_MAX) {
    next.description = `Keep the description under ${TASK_DESCRIPTION_MAX} characters.`;
  }
  // Estimated effort (wire v1.3): the timeline's hollow duration bar scales
  // from it, so a non-positive or blank estimate is a form error.
  const effortError = validateEffortHours(String(input.estimatedEffortHours));
  if (effortError) next.estimatedEffortHours = effortError;
  const technical = isTechnicalTask(input.storyId, stories);
  if (technical && !next.description) {
    const missing = missingTechSections(input.description);
    if (missing.length > 0) {
      next.description =
        missing.length === TECH_SECTION_LABELS.length
          ? "Technical tasks need a description with a Definition of done, Acceptance Criteria, and Test coverage."
          : `Technical task definitions are missing: ${missing.join(", ")}.`;
    }
  }
  // The assignee is OPTIONAL (wire v1.4, D5): null (Unassigned) validates -
  // the old required-owner rule was dropped with the Owner-era forms.
  // Required links (wire v1.2): the selects offer no "None" option, so these
  // are backstops against a cleared/legacy empty value.
  if (input.projectId.length === 0) {
    next.projectId = "Choose the project this task belongs to.";
  }
  if (input.storyId.length === 0) {
    next.storyId = "Choose the story this task belongs to.";
  }
  if (task) {
    if (input.dependsOn.includes(task.id)) {
      next.dependsOn = "A task cannot be a prerequisite of itself.";
    } else {
      const violation = cycleViolation(task.id, input.dependsOn, tasks);
      if (violation !== null) {
        const offending = tasks.find((item) => item.id === violation);
        next.dependsOn = `That would create a dependency loop with “${
          offending?.title ?? "an existing task"
        }”.`;
      }
    }
  }
  return next;
}
