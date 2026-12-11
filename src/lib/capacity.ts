import type { Member, Task } from "./types";

/**
 * Dashboard capacity + velocity derivations (pure, `now` injectable for
 * deterministic tests). E33.6 introduced the metrics; E35.1 replaced the
 * global 8h/day constant with PER-MEMBER capacity - each roster member's
 * `capacityHoursPerDay` (wire v1.3, set when the member is created/edited,
 * server default 8).
 *
 * The wire model carries no per-task hour accounting, so used capacity
 * works from task counts against a documented assumption: one completed
 * task consumes one WORKDAY of its assignee - that assignee's effective hours,
 * not a global constant (a 4h/day member's done task costs 4h of capacity,
 * not 8). The window is the trailing 7 days (CAPACITY_WINDOW_DAYS).
 *
 * Completion timestamps use `statusChangedAt` (server-owned: the moment the
 * task entered its current status - i.e. Done), falling back to `updatedAt`
 * for rows that predate the E14.1 backfill.
 */
export const DEFAULT_CAPACITY_HOURS_PER_DAY = 8;
export const CAPACITY_WINDOW_DAYS = 7;

const DAY_MS = 86_400_000;

/** The timestamp a done task counts as completed (statusChangedAt, else updatedAt). */
export function completionTimestamp(task: Task): string {
  return task.statusChangedAt || task.updatedAt;
}

export interface VelocityWindow {
  /** Tasks completed inside the trailing window. */
  completed: number;
  /** Completions per day over the whole window (completed / windowDays). */
  perDay: number;
}

/**
 * Velocity over the trailing `days` window: tasks whose completion timestamp
 * falls in (now - days, now]. Non-done tasks never count.
 */
export function velocityLastNDays(
  tasks: Task[],
  days = CAPACITY_WINDOW_DAYS,
  now: number = Date.now(),
): VelocityWindow {
  const windowStartMs = now - days * DAY_MS;
  let completed = 0;
  for (const task of tasks) {
    if (task.status !== "done") continue;
    const t = new Date(completionTimestamp(task)).getTime();
    if (!Number.isNaN(t) && t > windowStartMs) completed += 1;
  }
  return { completed, perDay: completed / days };
}

export interface UnusedCapacity {
  /** Roster size - members with at least one in-scope task, else the full
      workspace roster (0 when the workspace has no members at all). */
  memberCount: number;
  /** 7-day completions (the "used capacity" input). */
  completed: number;
  /** Σ over the roster: member.capacityHoursPerDay x windowDays. */
  availableHours: number;
  /** Σ over each in-window completion: the COMPLETED TASK'S assignee's
      effective workday (one workday of work per task). */
  usedHours: number;
  /** max(0, available - used). */
  unusedHours: number;
  /** 0-100: the share of available capacity left unused (0 when none). */
  unusedPct: number;
}

export interface CapacityOptions {
  windowDays?: number;
  now?: number;
  /** Fallback workday for members missing a capacity (legacy/deleted). */
  fallbackHoursPerDay?: number;
}

/**
 * Unused capacity over the trailing window: the available (effective)
 * capacity of the roster minus the capacity consumed by the in-window
 * completions, expressed in hours and as a percentage.
 *
 * Available capacity is per-person (E35.1): each roster member contributes
 * their own `capacityHoursPerDay` x windowDays - a 6h/day member and an
 * 8h/day member contribute 42h and 56h of a 7-day window, not a shared
 * constant. Used capacity is likewise per-member: each completion consumes
 * one effective workday of the completed task's assignee.
 *
 * The roster is the people actually on the in-scope work (members of any
 * in-scope task, regardless of its status); when the scope names no one it
 * falls back to the full workspace roster so an empty scope never renders a
 * degenerate "0h of 0h".
 */
export function unusedCapacity(
  tasks: Task[],
  members: Member[],
  options: CapacityOptions = {},
): UnusedCapacity {
  const {
    windowDays = CAPACITY_WINDOW_DAYS,
    now = Date.now(),
    fallbackHoursPerDay = DEFAULT_CAPACITY_HOURS_PER_DAY,
  } = options;

  const byId = new Map<string, Member>(members.map((member) => [member.id, member]));
  const capacityOf = (assigneeId: string | null): number => {
    const member = assigneeId !== null ? byId.get(assigneeId) : undefined;
    const value = member?.capacityHoursPerDay;
    return value !== undefined && value > 0 ? value : fallbackHoursPerDay;
  };

  const scopeIds = new Set<string>();
  for (const task of tasks) {
    if (task.assigneeId !== null) scopeIds.add(task.assigneeId);
  }
  const roster = scopeIds.size > 0 ? members.filter((member) => scopeIds.has(member.id)) : members;

  let availableHours = 0;
  for (const member of roster) availableHours += capacityOf(member.id) * windowDays;

  const windowStartMs = now - windowDays * DAY_MS;
  let completed = 0;
  let usedHours = 0;
  for (const task of tasks) {
    if (task.status !== "done") continue;
    const t = new Date(completionTimestamp(task)).getTime();
    if (Number.isNaN(t) || t <= windowStartMs) continue;
    completed += 1;
    usedHours += capacityOf(task.assigneeId);
  }

  const unusedHours = Math.max(0, availableHours - usedHours);
  const unusedPct =
    availableHours > 0 ? Math.round((unusedHours / availableHours) * 100) : 0;

  return {
    memberCount: roster.length,
    completed,
    availableHours,
    usedHours,
    unusedHours,
    unusedPct,
  };
}
