import { describe, expect, it } from "vitest";
import type { Member, Task } from "./types";
import {
  CAPACITY_WINDOW_DAYS,
  DEFAULT_CAPACITY_HOURS_PER_DAY,
  completionTimestamp,
  unusedCapacity,
  velocityLastNDays,
} from "./capacity";

const NOW = new Date("2026-06-12T12:00:00Z").getTime();

function task(overrides: Partial<Task> & Pick<Task, "id">): Task {
  return {
    title: "Task",
    description: "",
    status: "todo",
    priority: "medium",
    assigneeId: "member-1",
    projectId: "project-a",
    storyId: "story-a",
    parentId: null,
    dueDate: "2026-06-15",
    dependsOn: [],
    labelIds: [],
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt: "2026-06-01T00:00:00Z",
    statusChangedAt: "2026-06-01T00:00:00Z",
    estimatedEffortHours: 8,
    ...overrides,
  };
}

/** ISO timestamp N days before the deterministic NOW. */
function daysAgo(days: number): string {
  return new Date(NOW - days * 86_400_000).toISOString();
}

function member(id: string, capacity = 8): Member {
  return {
    id,
    name: `Person ${id}`,
    teamIds: ["team-1"],
    role: "developer",
    accountId: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    capacityHoursPerDay: capacity,
  };
}

const OWNERS = [member("member-1"), member("member-2"), member("member-3")];

describe("completionTimestamp", () => {
  it("prefers statusChangedAt", () => {
    const t = task({ id: "a", status: "done", statusChangedAt: daysAgo(1), updatedAt: daysAgo(5) });
    expect(completionTimestamp(t)).toBe(daysAgo(1));
  });

  it("falls back to updatedAt when statusChangedAt is empty", () => {
    const t = task({ id: "a", status: "done", statusChangedAt: "", updatedAt: daysAgo(2) });
    expect(completionTimestamp(t)).toBe(daysAgo(2));
  });
});

describe("velocityLastNDays", () => {
  it("empty workspace: zero completions, zero per-day", () => {
    expect(velocityLastNDays([], 7, NOW)).toEqual({ completed: 0, perDay: 0 });
  });

  it("counts only done tasks completed inside the trailing window", () => {
    const tasks = [
      task({ id: "in-window", status: "done", statusChangedAt: daysAgo(1) }),
      task({ id: "window-edge", status: "done", statusChangedAt: daysAgo(6) }),
      task({ id: "outside", status: "done", statusChangedAt: daysAgo(8) }),
      task({ id: "open", status: "todo", statusChangedAt: daysAgo(0) }),
      task({ id: "paused", status: "paused", statusChangedAt: daysAgo(0) }),
    ];
    const result = velocityLastNDays(tasks, 7, NOW);
    expect(result.completed).toBe(2);
    expect(result.perDay).toBeCloseTo(2 / 7);
  });

  it("excludes completions exactly at the window boundary (strictly after now - days)", () => {
    const tasks = [task({ id: "boundary", status: "done", statusChangedAt: daysAgo(7) })];
    expect(velocityLastNDays(tasks, 7, NOW).completed).toBe(0);
  });

  it("ignores invalid timestamps", () => {
    const tasks = [
      task({ id: "bad", status: "done", statusChangedAt: "not-a-date", updatedAt: "also-bad" }),
    ];
    expect(velocityLastNDays(tasks, 7, NOW).completed).toBe(0);
  });
});

describe("unusedCapacity", () => {
  it("no completions: the full per-member roster capacity is unused (100%)", () => {
    const roster = [member("member-1", 8), member("member-2", 6.5)];
    const tasks = [
      task({ id: "a", assigneeId: "member-1", status: "todo" }),
      task({ id: "b", assigneeId: "member-2", status: "todo" }),
    ];
    const result = unusedCapacity(tasks, roster, { now: NOW });
    expect(result.memberCount).toBe(2); // scope names two people
    expect(result.availableHours).toBe((8 + 6.5) * CAPACITY_WINDOW_DAYS); // 101.5h
    expect(result.usedHours).toBe(0);
    expect(result.unusedHours).toBe(result.availableHours);
    expect(result.unusedPct).toBe(100);
  });

  it("sums each roster member's own capacity (no global constant)", () => {
    const roster = [member("member-1", 4), member("member-2", 10), member("member-3", 8)];
    const tasks = [
      task({ id: "a", assigneeId: "member-1", status: "todo" }),
      task({ id: "b", assigneeId: "member-2", status: "todo" }),
    ];
    const result = unusedCapacity(tasks, roster, { now: NOW });
    // Only the two scoped members count: (4 + 10) x 7 = 98h, not 3 x 8 x 7.
    expect(result.availableHours).toBe(98);
  });

  it("subtracts the COMPLETED TASK'S member's workday per 7-day completion", () => {
    const roster = [member("member-1", 6), member("member-2", 10), member("member-3", 8)];
    const tasks = [
      // 6h member's done task costs 6h; 10h member's costs 10h - not 2 x 8.
      task({ id: "done-1", assigneeId: "member-1", status: "done", statusChangedAt: daysAgo(1) }),
      task({ id: "done-2", assigneeId: "member-2", status: "done", statusChangedAt: daysAgo(2) }),
      task({ id: "open-1", assigneeId: "member-3", status: "todo" }),
    ];
    const result = unusedCapacity(tasks, roster, { now: NOW });
    expect(result.memberCount).toBe(3);
    expect(result.completed).toBe(2);
    expect(result.availableHours).toBe((6 + 10 + 8) * 7); // 168h
    expect(result.usedHours).toBe(16); // 6 + 10 — one workday of each member
    expect(result.unusedHours).toBe(152);
    expect(result.unusedPct).toBe(Math.round((152 / 168) * 100)); // 91
  });

  it("clamps at zero when completions exceed the available capacity", () => {
    const roster = [member("member-1", 2)]; // 14h available over 7 days
    const tasks = Array.from({ length: 8 }, (_, i) =>
      task({ id: `d${i}`, assigneeId: "member-1", status: "done", statusChangedAt: daysAgo(1) }),
    );
    const result = unusedCapacity(tasks, roster, { now: NOW });
    expect(result.memberCount).toBe(1);
    expect(result.usedHours).toBe(16); // 8 x the member's 2h workday
    expect(result.unusedHours).toBe(0);
    expect(result.unusedPct).toBe(0);
  });

  it("falls back to the full workspace roster when the scope names no member", () => {
    const tasks = [task({ id: "a", assigneeId: null, status: "todo" })];
    const result = unusedCapacity(tasks, OWNERS, { now: NOW });
    expect(result.memberCount).toBe(3);
    expect(result.availableHours).toBe(3 * 8 * 7);
  });

  it("falls back to the default workday for a completed task with no member", () => {
    const tasks = [
      task({ id: "a", assigneeId: "member-1", status: "todo" }),
      task({ id: "orphan", assigneeId: null, status: "done", statusChangedAt: daysAgo(1) }),
    ];
    const result = unusedCapacity(tasks, [member("member-1", 6)], { now: NOW });
    expect(result.availableHours).toBe(6 * 7);
    expect(result.usedHours).toBe(DEFAULT_CAPACITY_HOURS_PER_DAY); // 8h fallback
  });

  it("empty workspace with no members: zero everywhere, no NaN", () => {
    const result = unusedCapacity([], [], { now: NOW });
    expect(result).toEqual({
      memberCount: 0,
      completed: 0,
      availableHours: 0,
      usedHours: 0,
      unusedHours: 0,
      unusedPct: 0,
    });
  });

  it("honors the injectable window", () => {
    const tasks = [
      task({ id: "a", assigneeId: "member-1", status: "done", statusChangedAt: daysAgo(10) }),
    ];
    // A 14-day window catches the 10-days-old completion (7-day misses it).
    const wide = unusedCapacity(tasks, [member("member-1", 6)], { now: NOW, windowDays: 14 });
    expect(wide.completed).toBe(1);
    expect(wide.availableHours).toBe(6 * 14);
    expect(wide.usedHours).toBe(6);
    const narrow = unusedCapacity(tasks, [member("member-1", 6)], { now: NOW });
    expect(narrow.completed).toBe(0);
    expect(narrow.usedHours).toBe(0);
  });
});
