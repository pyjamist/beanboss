import { describe, expect, it } from "vitest";
import {
  buildDepGraph,
  edgeLaneOffset,
  edgePathD,
  transitiveBackward,
  transitiveForward,
} from "./dep-graph";
import type { Task } from "./types";

function task(overrides: Partial<Task> & { id: string }): Task {
  const base: Task = {
    id: overrides.id,
    title: `Task ${overrides.id}`,
    description: "",
    projectId: "p1",
    assigneeId: "o1",
    storyId: "s1",
    parentId: null,
    dependsOn: [],
    labelIds: [],
    status: "todo",
    priority: "medium",
    dueDate: "2026-12-31",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    statusChangedAt: "2026-12-01T00:00:00.000Z",
    estimatedEffortHours: 8,
  };
  return { ...base, ...overrides };
}

function rankOf(model: ReturnType<typeof buildDepGraph>, id: string): number {
  return model.byId.get(id)?.rank ?? -1;
}

describe("dep-graph", () => {
  it("returns an empty model for no tasks", () => {
    const model = buildDepGraph([], [], null);
    expect(model.nodes).toHaveLength(0);
    expect(model.edges).toHaveLength(0);
    expect(model.rankCount).toBe(0);
    expect(model.focalId).toBeNull();
  });

  it("renders nothing in the default view when no task is open", () => {
    const a = task({ id: "a", status: "done" });
    const b = task({ id: "b", status: "done", dependsOn: ["a"] });
    const model = buildDepGraph([a, b], [a, b], null);
    expect(model.nodes).toHaveLength(0);
  });

  it("ranks a chain by longest path from the roots", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const c = task({ id: "c", dependsOn: ["b"] });
    const model = buildDepGraph([a, b, c], [a, b, c], null);
    expect(rankOf(model, "a")).toBe(0);
    expect(rankOf(model, "b")).toBe(1);
    expect(rankOf(model, "c")).toBe(2);
    expect(model.edges.map((e) => e.key).sort()).toEqual(["a->b", "b->c"]);
  });

  it("gives a diamond dependent max(parent ranks)+1 and both parent edges", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const c = task({ id: "c", dependsOn: ["a"] });
    const d = task({ id: "d", dependsOn: ["b", "c"] });
    const model = buildDepGraph([a, b, c, d], [a, b, c, d], null);
    expect(rankOf(model, "d")).toBe(2);
    expect(model.edges.map((e) => e.key).sort()).toEqual(["a->b", "a->c", "b->d", "c->d"]);
  });

  it("ranks an independent multi-parent task above each parent", () => {
    const x = task({ id: "x" });
    const y = task({ id: "y" });
    const z = task({ id: "z", dependsOn: ["x", "y"] });
    const model = buildDepGraph([x, y, z], [x, y, z], null);
    expect(rankOf(model, "x")).toBe(0);
    expect(rankOf(model, "y")).toBe(0);
    expect(rankOf(model, "z")).toBe(1);
  });

  it("includes referenced non-todo prerequisites as context nodes", () => {
    const done = task({ id: "d", status: "done" });
    const open = task({ id: "o", dependsOn: ["d"] });
    const model = buildDepGraph([open, done], [open, done], null);
    expect(model.byId.get("o")?.kind).toBe("open");
    expect(model.byId.get("d")?.kind).toBe("context");
    expect(model.edges.map((e) => e.key)).toEqual(["d->o"]);
  });


  it("keeps an open prerequisite referenced by another open task as open", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const model = buildDepGraph([a, b], [a, b], null);
    expect(model.byId.get("a")?.kind).toBe("open");
    expect(model.nodes).toHaveLength(2);
  });

  it("never dangles an edge: every endpoint is a visible node", () => {
    const a = task({ id: "a", status: "done" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const c = task({ id: "c", dependsOn: ["b"] });
    const independent = task({ id: "i" });
    const stray = task({ id: "s", status: "done" });
    const all = [a, b, c, independent, stray];
    const model = buildDepGraph(all, all, null);
    expect(model.byId.get("s")).toBeUndefined();
    for (const edge of model.edges) {
      expect(model.byId.has(edge.from)).toBe(true);
      expect(model.byId.has(edge.to)).toBe(true);
    }
  });

  it("isolates the exact backward+forward closure in focal mode (chain)", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const c = task({ id: "c", dependsOn: ["b"] });
    const d = task({ id: "d", dependsOn: ["c"] });
    const e = task({ id: "e" });
    const f = task({ id: "f", dependsOn: ["e"] });
    const all = [a, b, c, d, e, f];
    const model = buildDepGraph(all, all, "b");
    expect(model.focalId).toBe("b");
    expect(new Set(model.nodes.map((n) => n.task.id))).toEqual(new Set(["a", "b", "c", "d"]));
    expect(model.byId.get("a")?.role).toBe("backward");
    expect(model.byId.get("b")?.role).toBe("focal");
    expect(model.byId.get("c")?.role).toBe("forward");
    expect(model.byId.get("d")?.role).toBe("forward");
    expect(model.edges.map((e) => e.direction).sort()).toEqual(
      ["backward", "forward", "forward"],
    );
  });

  it("follows forward branches in the focal closure", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const c = task({ id: "c", dependsOn: ["a"] });
    const d = task({ id: "d", dependsOn: ["b"] });
    const model = buildDepGraph([a, b, c, d], [a, b, c, d], "a");
    expect(new Set(model.nodes.map((n) => n.task.id))).toEqual(new Set(["a", "b", "c", "d"]));
    expect(model.edges.map((e) => e.direction)).toEqual([
      "forward",
      "forward",
      "forward",
    ]);
  });

  it("dims non-todo closure members in focal mode", () => {
    const a = task({ id: "a", status: "done" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const model = buildDepGraph([b, a], [b, a], "b");
    expect(model.byId.get("a")?.kind).toBe("context");
    expect(model.byId.get("a")?.role).toBe("backward");
  });

  it("survives a synthetic cycle without looping or throwing", () => {
    const a = task({ id: "a", dependsOn: ["b"] });
    const b = task({ id: "b", dependsOn: ["a"] });
    const model = buildDepGraph([a, b], [a, b], null);
    expect(model.nodes).toHaveLength(2);
    expect(Number.isFinite(rankOf(model, "a"))).toBe(true);
    expect(Number.isFinite(rankOf(model, "b"))).toBe(true);
    expect(model.edges).toHaveLength(2);
  });

  it("exposes exact transitive closure helpers", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const c = task({ id: "c", dependsOn: ["b"] });
    const all = [a, b, c];
    expect(transitiveBackward(all, "c")).toEqual(new Set(["a", "b"]));
    expect(transitiveForward(all, "a")).toEqual(new Set(["b", "c"]));
    expect(transitiveBackward(all, "a")).toEqual(new Set());
    expect(transitiveForward(all, "c")).toEqual(new Set());
  });

  it("edges equal exactly the visible depends_on pairs (no phantom edges)", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const c = task({ id: "c", dependsOn: ["a"] });
    const d = task({ id: "d", dependsOn: ["b"] });
    const model = buildDepGraph([a, b, c, d], [a, b, c, d], null);
    expect(model.edges.map((e) => `${e.from}->${e.to}`).sort()).toEqual([
      "a->b",
      "a->c",
      "b->d",
    ]);
  });

  it("edgePathD draws a straight line for collinear endpoints", () => {
    expect(edgePathD(0, 10, 200, 10, 50)).toBe("M 0 10 H 193");
  });

  it("edgePathD rounds both corners of a downward elbow at laneX", () => {
    expect(edgePathD(0, 10, 200, 90, 50)).toBe(
      "M 0 10 H 42 Q 50 10 50 18 V 82 Q 50 90 58 90 H 193",
    );
  });

  it("edgePathD rounds both corners of an upward elbow at laneX", () => {
    expect(edgePathD(0, 90, 200, 10, 50)).toBe(
      "M 0 90 H 42 Q 50 90 50 82 V 18 Q 50 10 58 10 H 193",
    );
  });

  it("edgePathD clamps the radius to half the vertical run", () => {
    // dy = 4 -> r = 2 (the default 8 would overshoot the run).
    expect(edgePathD(0, 10, 200, 14, 50)).toBe(
      "M 0 10 H 48 Q 50 10 50 12 V 12 Q 50 14 52 14 H 193",
    );
  });

  it("edgePathD clamps the radius to the horizontal runs (no overshoot)", () => {
    // Adjacent columns: only 6px of run between laneX and the arrowhead start.
    expect(edgePathD(0, 10, 56, 90, 42)).toBe(
      "M 0 10 H 36 Q 42 10 42 16 V 84 Q 42 90 48 90 H 49",
    );
  });

  it("edgePathD degrades to a sharp elbow when no radius fits", () => {
    // laneX - sx - 1 = 0 -> r = 0 -> straight H/V/H segments.
    expect(edgePathD(0, 10, 56, 90, 1)).toBe("M 0 10 H 1 V 90 H 49");
  });

  it("edgePathD keeps every x coordinate within [sx, tx-7]", () => {
    const cases: Array<[number, number, number, number, number]> = [
      [0, 10, 200, 90, 50],
      [10, 200, 300, 20, 60],
      [0, 10, 56, 90, 42],
      [0, 10, 56, 14, 28],
    ];
    for (const [sx, sy, tx, ty, laneX] of cases) {
      const d = edgePathD(sx, sy, tx, ty, laneX);
      const xs: number[] = [];
      for (const part of d.trim().split(/\s+(?=[A-Z])/)) {
        const cmd = part[0];
        const nums = part.slice(1).trim().split(/\s+/).map(Number);
        if (cmd === "M") xs.push(nums[0]);
        else if (cmd === "H") xs.push(nums[0]);
        else if (cmd === "Q") xs.push(nums[0], nums[2]);
      }
      for (const x of xs) {
        expect(x).toBeGreaterThanOrEqual(sx);
        expect(x).toBeLessThanOrEqual(tx - 7);
      }
    }
  });

  it("edgeLaneOffset centers parallel lanes symmetrically", () => {
    expect(edgeLaneOffset(0, 1)).toBe(0);
    expect(edgeLaneOffset(0, 3)).toBe(-4);
    expect(edgeLaneOffset(1, 3)).toBe(0);
    expect(edgeLaneOffset(2, 3)).toBe(4);
    expect(edgeLaneOffset(0, 4)).toBe(-6);
    expect(edgeLaneOffset(3, 4)).toBe(6);
  });
  // E23.3: error-case audit - the view must survive every data shape the
  // server could not have produced (stale snapshots, hand-edited exports).

  it("dedupes repeated prerequisites into a single edge", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["a", "a"] });
    const model = buildDepGraph([a, b], [a, b], null);
    expect(model.edges.map((e) => e.key).sort()).toEqual(["a->b"]);
  });

  it("survives a self-dependency without looping or throwing", () => {
    const a = task({ id: "a", dependsOn: ["a"] });
    const model = buildDepGraph([a], [a], null);
    expect(model.nodes).toHaveLength(1);
    expect(Number.isFinite(rankOf(model, "a"))).toBe(true);
  });

  it("ignores references to tasks that do not exist", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["ghost"] });
    const model = buildDepGraph([a, b], [a, b], null);
    expect(model.byId.has("ghost")).toBe(false);
    expect(model.edges).toHaveLength(0);
    expect(model.nodes.map((n) => n.task.id).sort()).toEqual(["a", "b"]);
  });

  it("treats an unknown focal id as the default view", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b", dependsOn: ["a"] });
    const model = buildDepGraph([a, b], [a, b], "nope");
    expect(model.focalId).toBe(null);
    expect(model.edges.map((e) => e.key)).toEqual(["a->b"]);
  });

  it("survives a cycle in focal mode without looping", () => {
    const a = task({ id: "a", dependsOn: ["b"] });
    const b = task({ id: "b", dependsOn: ["a"] });
    const model = buildDepGraph([a, b], [a, b], "a");
    expect(new Set(model.nodes.map((n) => n.task.id))).toEqual(new Set(["a", "b"]));
    expect(Number.isFinite(rankOf(model, "b"))).toBe(true);
  });

  it("E31.1: the 'all tasks' scope renders every task solid, with zero context nodes", () => {
    const a = task({ id: "a", status: "done" });
    const b = task({ id: "b", status: "paused", dependsOn: ["a"] });
    const c = task({ id: "c", status: "in_progress", dependsOn: ["b"] });
    const d = task({ id: "d", dependsOn: ["c"] });
    const model = buildDepGraph(
      [a, b, c, d],
      [a, b, c, d],
      null,
      ["todo", "in_progress", "paused", "done"],
    );
    expect(model.nodes.map((n) => n.task.id).sort()).toEqual(["a", "b", "c", "d"]);
    expect(model.nodes.every((n) => n.kind === "open")).toBe(true);
    expect(model.edges.map((e) => e.key).sort()).toEqual(["a->b", "b->c", "c->d"]);
  });

  it("E31.1: the 'todo + in_progress' scope marks done/paused prerequisites as context", () => {
    const a = task({ id: "a", status: "done" });
    const b = task({ id: "b", status: "paused", dependsOn: ["a"] });
    const c = task({ id: "c", status: "in_progress", dependsOn: ["b"] });
    const d = task({ id: "d", dependsOn: ["c"] });
    const model = buildDepGraph([a, b, c, d], [a, b, c, d], null, ["todo", "in_progress"]);
    // c (in_progress) and d (todo) are in scope; b (paused, directly
    // referenced by c) joins as context. Context does not cascade - a
    // (prerequisite of context node b) never enters the model.
    expect(model.byId.get("c")?.kind).toBe("open");
    expect(model.byId.get("d")?.kind).toBe("open");
    expect(model.byId.get("b")?.kind).toBe("context");
    expect(model.byId.get("a")).toBeUndefined();
    expect(model.edges.map((e) => e.key).sort()).toEqual(["b->c", "c->d"]);
  });
});
