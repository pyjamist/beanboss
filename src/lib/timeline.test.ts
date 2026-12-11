import { describe, expect, it } from "vitest";
import {
  MIN_RANGE_DAYS,
  RANGE_PAD_DAYS,
  addDaysKey,
  actualDurationDays,
  actualPairText,
  barTooltip,
  buildTimeline,
  dayIndex,
  daysBetween,
  deriveBar,
  estimateDays,
  isWeekendKey,
} from "./timeline";
import type { Member, Task } from "./types";

const NOW = "2026-11-24T12:00:00Z";
const NOW_MS = new Date(NOW).getTime();

function task(over: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Task",
    description: "",
    projectId: "project-a",
    assigneeId: "o1",
    storyId: "story-a",
    parentId: null,
    dependsOn: [],
    labelIds: [],
    status: "todo",
    priority: "medium",
    dueDate: "2026-12-05",
    createdAt: NOW,
    updatedAt: NOW,
    statusChangedAt: NOW,
    estimatedEffortHours: 8,
    ...over,
  };
}

function member(id: string, capacity = 8): Member {
  return {
    id,
    name: `Person ${id}`,
    teamIds: ["team-a"],
    role: "developer",
    accountId: null,
    createdAt: NOW,
    updatedAt: NOW,
    capacityHoursPerDay: capacity,
  };
}

describe("addDaysKey / daysBetween", () => {
  it("adds and subtracts calendar days across a month boundary", () => {
    expect(addDaysKey("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDaysKey("2026-11-30", -1)).toBe("2026-11-29");
  });

  it("counts whole days between two keys", () => {
    expect(daysBetween("2026-11-24", "2026-12-05")).toBe(11);
    expect(daysBetween("2026-12-05", "2026-11-24")).toBe(-11);
    expect(daysBetween("bogus", "2026-12-05")).toBeNull();
  });

  it("flags weekend keys", () => {
    expect(isWeekendKey("2026-11-28")).toBe(true); // Saturday
    expect(isWeekendKey("2026-11-29")).toBe(true); // Sunday
    expect(isWeekendKey("2026-11-30")).toBe(false); // Monday
  });
});

describe("estimateDays", () => {
  it("converts 40h at 8h/day into a 5-day bar", () => {
    expect(estimateDays(40, 8)).toBe(5);
  });

  it("scales by the member's capacity (40h at 5h/day is 8 days)", () => {
    expect(estimateDays(40, 5)).toBe(8);
  });

  it("rounds UP to whole days (4h at 8h/day is still one day)", () => {
    expect(estimateDays(4, 8)).toBe(1);
    expect(estimateDays(9, 8)).toBe(2);
  });

  it("never returns fewer than one day", () => {
    expect(estimateDays(1, 8)).toBe(1);
  });

  it("exactly-integer estimates do not gain a day (float epsilon)", () => {
    expect(estimateDays(16, 8)).toBe(2);
    expect(estimateDays(7, 7)).toBe(1);
  });

  it("falls back to the default workday for a non-positive capacity", () => {
    expect(estimateDays(40, 0)).toBe(5);
  });
});

describe("actualDurationDays", () => {
  it("todo: no work has started — zero", () => {
    expect(actualDurationDays(task(), NOW_MS)).toBe(0);
  });

  it("done: completion (statusChangedAt) minus creation", () => {
    const t = task({
      status: "done",
      createdAt: "2026-11-20T00:00:00Z",
      statusChangedAt: "2026-11-23T00:00:00Z",
    });
    expect(actualDurationDays(t, NOW_MS)).toBe(3);
  });

  it("in-progress / paused: now minus creation (fractional days)", () => {
    const inProgress = task({ status: "in_progress", createdAt: "2026-11-22T12:00:00Z" });
    expect(actualDurationDays(inProgress, NOW_MS)).toBe(2);
    const paused = task({ status: "paused", createdAt: "2026-11-21T00:00:00Z" });
    expect(actualDurationDays(paused, NOW_MS)).toBe(3.5);
  });

  it("grows with elapsed time (now is injectable)", () => {
    const t = task({ status: "in_progress", createdAt: "2026-11-22T12:00:00Z" });
    expect(actualDurationDays(t, NOW_MS)).toBe(2);
    expect(actualDurationDays(t, NOW_MS + 86_400_000 * 3)).toBe(5);
  });

  it("clamps at zero and survives invalid timestamps", () => {
    const inverted = task({
      status: "done",
      createdAt: "2026-11-23T00:00:00Z",
      statusChangedAt: "2026-11-20T00:00:00Z",
    });
    expect(actualDurationDays(inverted, NOW_MS)).toBe(0);
    expect(actualDurationDays(task({ createdAt: "bogus" }), NOW_MS)).toBe(0);
  });
});

describe("deriveBar", () => {
  it("anchors the hollow bar at the due date with length = estimate in workdays", () => {
    const bar = deriveBar(
      task({ estimatedEffortHours: 40 }),
      [],
      8,
      NOW_MS,
    );
    expect(bar.end).toBe("2026-12-05");
    expect(bar.estDays).toBe(5);
    expect(bar.start).toBe(addDaysKey("2026-12-05", -4));
    expect(daysBetween(bar.start, bar.end)).toBe(4);
  });

  it("scales the length by the member's capacity (40h @ 5h/day → 8 days)", () => {
    const bar = deriveBar(task({ estimatedEffortHours: 40 }), [], 5, NOW_MS);
    expect(bar.estDays).toBe(8);
    expect(bar.start).toBe(addDaysKey("2026-12-05", -7));
  });

  it("todo: zero fill (no actual work yet)", () => {
    const bar = deriveBar(task(), [], 8, NOW_MS);
    expect(bar.fill).toBe(0);
  });

  it("done: fill = actual duration over the estimate, clamped at 1", () => {
    const onTime = task({
      status: "done",
      estimatedEffortHours: 40,
      createdAt: "2026-11-30T00:00:00Z",
      statusChangedAt: "2026-12-04T00:00:00Z", // 4 of 5 days
    });
    expect(deriveBar(onTime, [], 8, NOW_MS).fill).toBeCloseTo(0.8);
    const over = task({
      status: "done",
      estimatedEffortHours: 8,
      createdAt: "2026-11-20T00:00:00Z",
      statusChangedAt: "2026-12-04T00:00:00Z", // 14 days on a 1-day estimate
    });
    expect(deriveBar(over, [], 8, NOW_MS).fill).toBe(1);
  });

  it("in-progress: fill tracks now (grows with elapsed time)", () => {
    const t = task({
      status: "in_progress",
      estimatedEffortHours: 40,
      createdAt: "2026-11-22T12:00:00Z", // 2 days before NOW
    });
    expect(deriveBar(t, [], 8, NOW_MS).fill).toBeCloseTo(2 / 5);
    expect(deriveBar(t, [], 8, NOW_MS + 86_400_000).fill).toBeCloseTo(3 / 5);
  });

  it("keeps the backlog-conflict flag (prerequisite due on/after the due date)", () => {
    const later = task({ id: "p1", dueDate: "2026-12-07" });
    const sameDay = task({ id: "p2", dueDate: "2026-12-05" });
    const before = task({ id: "p3", dueDate: "2026-12-04" });
    expect(deriveBar(task({ dependsOn: ["p1"] }), [later], 8, NOW_MS).conflict).toBe(true);
    expect(deriveBar(task({ dependsOn: ["p2"] }), [sameDay], 8, NOW_MS).conflict).toBe(true);
    expect(deriveBar(task({ dependsOn: ["p3"] }), [before], 8, NOW_MS).conflict).toBe(false);
  });

  it("the conflict ring does not change the estimate-based geometry", () => {
    const later = task({ id: "p1", dueDate: "2026-12-07" });
    const bar = deriveBar(task({ dependsOn: ["p1"], estimatedEffortHours: 40 }), [later], 8, NOW_MS);
    expect(bar.conflict).toBe(true);
    expect(bar.estDays).toBe(5);
    expect(bar.start).toBe(addDaysKey("2026-12-05", -4));
  });

  it("ignores unknown prerequisite ids", () => {
    const bar = deriveBar(task({ dependsOn: ["missing"] }), [], 8, NOW_MS);
    expect(bar.conflict).toBe(false);
  });
});

describe("buildTimeline", () => {
  it("sorts rows by end date (then start date)", () => {
    const late = task({ id: "late", dueDate: "2026-12-20" });
    const early = task({ id: "early", dueDate: "2026-11-28" });
    const model = buildTimeline([late, early], [late, early], []);
    expect(model.rows.map((row) => row.task.id)).toEqual(["early", "late"]);
  });

  it("pads the range one week on each side of the estimate-based content", () => {
    // a: 8h @ 8h/day → 1-day bar (start = due 2026-11-28)
    // b: 40h @ 8h/day → 5-day bar (start 2026-12-16 .. end 2026-12-20)
    const a = task({ id: "a", dueDate: "2026-11-28", estimatedEffortHours: 8 });
    const b = task({ id: "b", dueDate: "2026-12-20", estimatedEffortHours: 40 });
    const model = buildTimeline([a, b], [a, b], []);
    // content: min start 2026-11-28 .. max end 2026-12-20
    expect(model.rangeStart).toBe(addDaysKey("2026-11-28", -RANGE_PAD_DAYS));
    expect(model.rangeEnd).toBe(addDaysKey("2026-12-20", RANGE_PAD_DAYS));
    const span = daysBetween(model.rangeStart, model.rangeEnd);
    expect(span).not.toBeNull();
    expect(model.dayCount).toBe((span ?? -1) + 1);
  });

  it("never returns a range shorter than four weeks", () => {
    const model = buildTimeline([task()], [task()], []);
    expect(model.dayCount).toBeGreaterThanOrEqual(MIN_RANGE_DAYS);
  });

  it("returns an empty 28-day range centered on today when there are no tasks", () => {
    const model = buildTimeline([], []);
    expect(model.rows).toEqual([]);
    expect(model.dayCount).toBe(MIN_RANGE_DAYS);
  });

  it("resolves prerequisites from the full task list, not just the scope", () => {
    const prereq = task({ id: "out-of-scope", dueDate: "2026-12-11" });
    const scoped = task({ id: "s1", dueDate: "2026-12-10", dependsOn: ["out-of-scope"] });
    const model = buildTimeline([scoped], [scoped, prereq], [], NOW_MS);
    // The conflict flag survives the E35.1 re-derivation - and the geometry
    // stays estimate-based (8h @ 8h/day → one day ending at the due date).
    expect(model.rows[0].conflict).toBe(true);
    expect(model.rows[0].start).toBe("2026-12-10");
    expect(model.rows[0].estDays).toBe(1);
  });

  it("scales each bar by ITS member's capacity (no global workday)", () => {
    const members = [member("o1", 8), member("o2", 5)];
    const fast = task({ id: "fast", assigneeId: "o1", estimatedEffortHours: 40 });
    const slow = task({ id: "slow", assigneeId: "o2", estimatedEffortHours: 40 });
    const model = buildTimeline([fast, slow], [fast, slow], members, NOW_MS);
    const byId = new Map(model.rows.map((row) => [row.task.id, row]));
    expect(byId.get("fast")?.estDays).toBe(5); // 40h / 8h
    expect(byId.get("slow")?.estDays).toBe(8); // 40h / 5h
  });

  it("falls back to the default workday when the member is unknown", () => {
    const known = task({ id: "k", assigneeId: "o1", estimatedEffortHours: 40 });
    const orphan = task({ id: "x", assigneeId: "missing", estimatedEffortHours: 40 });
    const model = buildTimeline([known, orphan], [known, orphan], [member("o1", 5)], NOW_MS);
    const byId = new Map(model.rows.map((row) => [row.task.id, row]));
    expect(byId.get("k")?.estDays).toBe(8); // 40h / 5h
    expect(byId.get("x")?.estDays).toBe(5); // 40h / 8h fallback
  });
});

describe("dayIndex", () => {
  it("maps a day to its clamped index within the range", () => {
    expect(dayIndex("2026-11-24", "2026-11-24", 28)).toBe(0);
    expect(dayIndex("2026-11-30", "2026-11-24", 28)).toBe(6);
    expect(dayIndex("2020-01-01", "2026-11-24", 28)).toBe(0);
    expect(dayIndex("2030-01-01", "2026-11-24", 28)).toBe(27);
  });
});

describe("actualPairText / barTooltip (E36.2)", () => {
  // All dates use the CURRENT year so formatDay/formatDueDate never append a
  // year suffix, and noon-UTC instants stay on the same calendar day in every
  // realistic timezone (the formatters render local time).
  const YEAR = new Date().getFullYear();
  const doneTask = task({
    title: "Ship the thing",
    status: "done",
    dueDate: `${YEAR}-12-05`,
    createdAt: `${YEAR}-11-30T12:00:00Z`,
    statusChangedAt: `${YEAR}-12-02T12:00:00Z`,
    estimatedEffortHours: 40,
  });
  const openTask = task({
    title: "Keep going",
    status: "in_progress",
    dueDate: `${YEAR}-12-05`,
    createdAt: `${YEAR}-11-30T12:00:00Z`,
    estimatedEffortHours: 40,
  });

  it("done: the actual pair is creation → completion", () => {
    expect(actualPairText(doneTask)).toBe(
      `Nov 30 – Dec 2`,
    );
  });

  it("in-progress and paused: the actual end reads 'in progress'", () => {
    expect(actualPairText(openTask)).toBe("Nov 30 – in progress");
    expect(actualPairText({ ...openTask, status: "paused" })).toBe(
      "Nov 30 – in progress",
    );
  });

  it("todo: no work has started, so the actual pair is an em dash", () => {
    expect(actualPairText({ ...openTask, status: "todo" })).toBe("—");
  });

  it("the full tooltip carries planned + actual and NO task name", () => {
    // 40h at 8h/day → a 5-day hollow bar ending on the due date:
    // Dec 1 – Dec 5.
    const row = { task: doneTask, ...deriveBar(doneTask, [], 8, NOW_MS) };
    expect(row.start).toBe(`${YEAR}-12-01`);
    expect(row.end).toBe(`${YEAR}-12-05`);
    expect(barTooltip(row)).toBe(
      "Planned: Dec 1 – Dec 5 · Actual: Nov 30 – Dec 2",
    );
    expect(barTooltip(row)).not.toContain(doneTask.title);
  });
});