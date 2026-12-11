import { describe, expect, it } from "vitest";
import type { Task } from "./types";
import {
  buildGraph,
  MAX_FORECAST_DAYS,
  MIN_SPAN_DAYS,
  VELOCITY_WINDOW_DAYS,
} from "./graph";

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
    dueDate: "2026-01-15",
    dependsOn: [],
    labelIds: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    statusChangedAt: "2026-01-01T00:00:00Z",
    estimatedEffortHours: 8,
    ...overrides,
  };
}

function day(day: number): string {
  return `2026-06-${String(day).padStart(2, "0")}T12:00:00Z`;
}

/** Deterministic "today" for all cases. */
const TODAY = "2026-06-12";
const graph = (tasks: Task[]) => buildGraph(tasks, TODAY);

describe("buildGraph", () => {
  it("empty workspace", () => {
    const model = graph([]);
    expect(model.points).toEqual([]);
    expect(model.total).toBe(0);
    expect(model.velocityPerDay).toBeNull();
    expect(model.forecast).toBeNull();
    expect(model.complete).toBe(false);
  });

  it("closes out on day one", () => {
    // Both instants stay on 2026-05-10. The completion used to be
    // 2026-05-11T04:00:00Z, which is the 10th at UTC-8 but the 11th in UTC, so
    // the day-one bucket only saw the completion on a westward-shifted clock.
    const model = graph([
      task({ id: "t1", createdAt: "2026-05-10T12:00:00Z" }),
      task({
        id: "t2",
        status: "done",
        createdAt: "2026-05-10T12:00:00Z",
        updatedAt: "2026-05-10T18:00:00Z",
      }),
    ]);
    const first = model.points[0];
    expect(first.total).toBe(2);
    expect(first.done).toBe(1);
    expect(model.complete).toBe(false);
    expect(model.forecast).toBeNull(); // completion predates the velocity window
  });

  it("cumulative series is monotonic and ends at totals", () => {
    const model = graph([
      task({ id: "t1", createdAt: day(1) }),
      task({ id: "t2", createdAt: day(10) }),
      task({ id: "t3", status: "done", createdAt: day(2), updatedAt: day(5) }),
      task({ id: "t4", status: "done", createdAt: day(3), updatedAt: day(6) }),
    ]);
    const last = model.points[model.points.length - 1];
    expect(last.total).toBe(4);
    expect(last.done).toBe(2);
    expect(last.day).toBe("2026-06-12"); // today
    for (let i = 1; i < model.points.length; i += 1) {
      expect(model.points[i].total).toBeGreaterThanOrEqual(model.points[i - 1].total);
      expect(model.points[i].done).toBeGreaterThanOrEqual(model.points[i - 1].done);
    }
  });

  it("spans at least MIN_SPAN_DAYS when the project is young", () => {
    const model = graph([
      task({ id: "t1", createdAt: "2026-06-11T08:00:00Z" }),
      task({ id: "t2", createdAt: "2026-06-12T08:00:00Z" }),
    ]);
    expect(model.points.length).toBe(MIN_SPAN_DAYS);
    expect(model.points[model.points.length - 1].day).toBe("2026-06-12");
  });

  it("does not pad when history is longer than the minimum span", () => {
    const model = graph([
      task({ id: "t1", createdAt: "2026-05-01T08:00:00Z", status: "done", updatedAt: "2026-05-03T08:00:00Z" }),
    ]);
    expect(model.points.length).toBe(43); // May 1 .. Jun 12 inclusive
    expect(model.points[0].day).toBe("2026-05-01");
  });

  it("computes velocity over the trailing window", () => {
    // 3 completions inside the last 14 days (Jun 2, Jun 5, today Jun 12).
    const model = graph([
      task({ id: "t1", createdAt: day(1), status: "done", updatedAt: day(2) }),
      task({ id: "t2", createdAt: day(1), status: "done", updatedAt: day(5) }),
      task({ id: "t3", createdAt: day(1), status: "done", updatedAt: "2026-06-12T08:00:00Z" }),
    ]);
    expect(model.velocityPerDay).toBeCloseTo(3 / VELOCITY_WINDOW_DAYS);
    expect(model.forecast).toBeNull(); // nothing open
  });

  it("ignores completions older than the trailing window", () => {
    const model = graph([
      task({ id: "t1", createdAt: "2026-04-01T08:00:00Z", status: "done", updatedAt: "2026-04-02T08:00:00Z" }),
    ]);
    expect(model.velocityPerDay).toBeNull();
    expect(model.forecast).toBeNull();
    expect(model.complete).toBe(true);
  });

  it("forecasts completion from velocity", () => {
    // 2 done in the 14-day window (2/14 per day) and 3 open
    // -> ceil(3 / (2/14)) = ceil(21) = 21 days.
    const model = graph([
      task({ id: "t1", createdAt: day(1), status: "done", updatedAt: day(2) }),
      task({ id: "t2", createdAt: day(1), status: "done", updatedAt: day(3) }),
      task({ id: "t3", createdAt: day(1) }),
      task({ id: "t4", createdAt: day(1), status: "in_progress" }),
      task({ id: "t5", createdAt: day(1) }),
    ]);
    expect(model.velocityPerDay).toBeCloseTo(2 / VELOCITY_WINDOW_DAYS);
    expect(model.forecast?.daysFromToday).toBe(21);
    expect(model.forecast?.projectedDay).toBe("2026-07-03");
  });

  it("marks a complete project with no forecast", () => {
    const model = graph([
      task({ id: "t1", createdAt: day(1), status: "done", updatedAt: "2026-06-12T08:00:00Z" }),
      task({ id: "t2", createdAt: day(1), status: "done", updatedAt: "2026-06-12T08:00:00Z" }),
    ]);
    expect(model.complete).toBe(true);
    expect(model.open).toBe(0);
    expect(model.forecast).toBeNull();
  });

  it("caps the forecast at MAX_FORECAST_DAYS", () => {
    // 1 done in the window (0.0714/day) and 40 open -> 560 days -> capped.
    const tasks = [task({ id: "d1", createdAt: day(1), status: "done", updatedAt: day(2) })];
    for (let i = 0; i < 40; i += 1) {
      tasks.push(task({ id: `o${i}`, createdAt: day(1) }));
    }
    const model = graph(tasks);
    expect(model.velocityPerDay).not.toBeNull();
    expect(model.forecast).toBeNull();
    expect(Math.ceil(model.open / (model.velocityPerDay as number)) > MAX_FORECAST_DAYS).toBe(true);
  });

  it("treats paused tasks as open", () => {
    const model = graph([
      task({ id: "t1", createdAt: day(1), status: "done", updatedAt: day(2) }),
      task({ id: "t2", createdAt: day(1), status: "paused" }),
    ]);
    expect(model.done).toBe(1);
    expect(model.open).toBe(1);
  });
});