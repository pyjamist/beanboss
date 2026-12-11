import type { Task } from "./types";

/** Node roles in focal mode; the default (no focal) view carries no roles. */
export type DepRole = "focal" | "backward" | "forward";

export interface DepNode {
  task: Task;
  /** "open" nodes are todo tasks; "context" nodes are non-todo nodes
   *  included only to complete an edge (rendered dimmed). */
  kind: "open" | "context";
  /** Role relative to the focal task (focal mode), or null in default mode. */
  role: DepRole | null;
  /** Column: longest path from a root within the visible graph. */
  rank: number;
  /** Row within the column (barycentric-ordered). */
  row: number;
}

export interface DepEdge {
  /** Prerequisite task id (source). */
  from: string;
  /** Dependent task id (target). */
  to: string;
  key: string;
  /** Direction relative to the focal task (focal mode), or null by default. */
  direction: "backward" | "forward" | null;
}

export interface DepModel {
  nodes: DepNode[];
  edges: DepEdge[];
  byId: Map<string, DepNode>;
  /** Number of columns (ranks); 0 when the model is empty. */
  rankCount: number;
  /** Rows per rank (index = rank). */
  rowsPerRank: number[];
  /** The focused task id (focal mode), or null in the default view. */
  focalId: string | null;
}

function taskById(tasks: Task[]): Map<string, Task> {
  const map = new Map<string, Task>();
  for (const task of tasks) map.set(task.id, task);
  return map;
}

/** All transitive prerequisites of `id` (any status, cycle-robust). */
export function transitiveBackward(tasks: Task[], id: string): Set<string> {
  const map = taskById(tasks);
  const out = new Set<string>();
  const stack: string[] = [...(map.get(id)?.dependsOn ?? [])];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    if (current === id || out.has(current)) continue;
    out.add(current);
    const node = map.get(current);
    if (node) stack.push(...node.dependsOn);
  }
  return out;
}

/** All transitive dependents of `id` (any status, cycle-robust). */
export function transitiveForward(tasks: Task[], id: string): Set<string> {
  const dependents = new Map<string, string[]>();
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      const list = dependents.get(dep);
      if (list) list.push(task.id);
      else dependents.set(dep, [task.id]);
    }
  }
  const out = new Set<string>();
  const stack: string[] = [id];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const next of dependents.get(current) ?? []) {
      if (next === id || out.has(next)) continue;
      out.add(next);
      stack.push(next);
    }
  }
  return out;
}

/**
 * Longest-path-from-roots ranking over the visible subgraph. The service
 * guarantees acyclicity; the visiting-state guard makes a (impossible) cycle
 * terminate with finite ranks instead of recursing forever.
 */
function assignRanks(
  ids: string[],
  map: Map<string, Task>,
  visible: Set<string>,
): Map<string, number> {
  const incoming = new Map<string, string[]>();
  for (const id of ids) {
    const node = map.get(id);
    if (!node) continue;
    incoming.set(id, node.dependsOn.filter((dep) => visible.has(dep)));
  }
  const rank = new Map<string, number>();
  const state = new Map<string, 0 | 1 | 2>();
  const rankOf = (id: string): number => {
    const status = state.get(id) ?? 0;
    if (status === 2) return rank.get(id) ?? 0;
    if (status === 1) return -1; // cycle guard
    state.set(id, 1);
    let r = 0;
    for (const dep of incoming.get(id) ?? []) {
      const dr = rankOf(dep);
      if (dr + 1 > r) r = dr + 1;
    }
    rank.set(id, r);
    state.set(id, 2);
    return r;
  };
  for (const id of ids) rankOf(id);
  return rank;
}

/**
 * Centered lane offset (px) for parallel edges that share a source column:
 * 0 for a single edge, ±4px per extra edge, so parallel connectors form a
 * clean ladder instead of overlapping on one line.
 */
export function edgeLaneOffset(laneIndex: number, laneCount: number): number {
  if (laneCount <= 1) return 0;
  return (laneIndex - (laneCount - 1) / 2) * 4;
}

/**
 * Rounded elbow path from (sx, sy) to just before the arrowhead (tx, ty).
 * The vertical connector is fixed at `laneX` - the caller guarantees it sits
 * inside the gap after the source column, so the connector can never cross
 * a node box (E23.1: the old midX routing landed inside intermediate
 * columns for long edges and read as phantom edges). Corner radii are
 * clamped to the vertical run and to both horizontal runs, so the path can
 * never overshoot. Collinear endpoints degrade to a straight line.
 */
export function edgePathD(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  laneX: number,
  radius = 8,
): string {
  const endX = tx - 7;
  if (sy === ty) return `M ${sx} ${sy} H ${endX}`;
  const dir = ty > sy ? 1 : -1;
  const dy = Math.abs(ty - sy);
  const r = Math.max(
    0,
    Math.min(radius, dy / 2, laneX - sx - 1, endX - laneX - 1),
  );
  if (r <= 0) {
    return `M ${sx} ${sy} H ${laneX} V ${ty} H ${endX}`;
  }
  return [
    `M ${sx} ${sy}`,
    `H ${laneX - r}`,
    `Q ${laneX} ${sy} ${laneX} ${sy + dir * r}`,
    `V ${ty - dir * r}`,
    `Q ${laneX} ${ty} ${laneX + r} ${ty}`,
    `H ${endX}`,
  ].join(" ");
}

/**
 * Build the dependency graph model (E22.1).
 *
 * Default mode (`focalId` null): nodes are the in-scope tasks in `tasks` -
 * the ones whose status is in `openStatuses` (default: todo only) - plus, as
 * context nodes, the out-of-scope prerequisites they reference, so no edge
 * dangles. E31.1: `openStatuses` is the view's scope filter ("All tasks"
 * passes every status - zero context nodes; "All Todo and In Progress tasks"
 * passes that pair, so done/paused prerequisites render as context). Focal
 * mode: nodes are the focal task plus its full transitive backward
 * (prerequisite) + forward (dependent) closure, computed across `allTasks`
 * (a closure can leave the project scope); `tasks` is ignored.
 */
export function buildDepGraph(
  tasks: Task[],
  allTasks: Task[],
  focalId: string | null = null,
  openStatuses: readonly Task["status"][] = ["todo"],
): DepModel {
  const all = taskById(allTasks);
  const roles = new Map<string, DepRole>();
  let focal: string | null = null;
  let visibleIds: string[];

  if (focalId && all.has(focalId)) {
    focal = focalId;
    const backward = transitiveBackward(allTasks, focalId);
    const forward = transitiveForward(allTasks, focalId);
    roles.set(focalId, "focal");
    for (const id of backward) roles.set(id, "backward");
    for (const id of forward) roles.set(id, "forward");
    visibleIds = [focalId, ...backward, ...forward];
  } else {
    const open = tasks.filter((t) => openStatuses.includes(t.status));
    const openIds = new Set(open.map((t) => t.id));
    const context = new Set<string>();
    for (const task of open) {
      for (const dep of task.dependsOn) {
        if (!openIds.has(dep) && all.has(dep)) context.add(dep);
      }
    }
    visibleIds = [...openIds, ...context];
  }

  // Drop ids that cannot resolve (stale snapshot safety).
  visibleIds = visibleIds.filter((id) => all.has(id));
  const visible = new Set(visibleIds);
  const ranks = assignRanks(visibleIds, all, visible);

  // Columns first, then one barycentric pass: rows follow the mean row of a
  // node's visible prerequisites (all in earlier columns by construction).
  const byRank = new Map<number, string[]>();
  for (const id of visibleIds) {
    const r = ranks.get(id) ?? 0;
    const list = byRank.get(r);
    if (list) list.push(id);
    else byRank.set(r, [id]);
  }
  const rankCount = byRank.size === 0 ? 0 : Math.max(...byRank.keys()) + 1;
  const rowOf = new Map<string, number>();
  const titleOf = (id: string) => String(all.get(id)?.title ?? "");
  for (let r = 0; r < rankCount; r += 1) {
    const column = byRank.get(r) ?? [];
    if (r === 0) {
      column.sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
    } else {
      const mean = (id: string) => {
        const deps = (all.get(id)?.dependsOn ?? []).filter((d) => rowOf.has(d));
        if (deps.length === 0) return 0;
        return deps.reduce((sum, d) => sum + (rowOf.get(d) ?? 0), 0) / deps.length;
      };
      column.sort(
        (a, b) => mean(a) - mean(b) || titleOf(a).localeCompare(titleOf(b)),
      );
    }
    column.forEach((id, index) => rowOf.set(id, index));
  }

  const nodes: DepNode[] = [];
  for (let r = 0; r < rankCount; r += 1) {
    for (const id of byRank.get(r) ?? []) {
      const task = all.get(id);
      if (!task) continue;
      nodes.push({
        task,
        kind: openStatuses.includes(task.status) ? "open" : "context",
        role: roles.get(id) ?? null,
        rank: r,
        row: rowOf.get(id) ?? 0,
      });
    }
  }
  const byId = new Map<string, DepNode>();
  for (const node of nodes) byId.set(node.task.id, node);

  const edges: DepEdge[] = [];
  const seenEdges = new Set<string>();
  for (const node of nodes) {
    for (const dep of node.task.dependsOn) {
      if (!byId.has(dep)) continue;
      const key = `${dep}->${node.task.id}`;
      // A snapshot's depends_on can carry repeated entries (stale or
      // hand-edited data; the server rejects duplicates on write). A
      // duplicate edge would render as a doubled, 4px-lane-offset line, so
      // the view dedupes regardless (E23.3 audit).
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);
      const toRole = roles.get(node.task.id);
      edges.push({
        from: dep,
        to: node.task.id,
        key,
        direction: focal
          ? toRole === "forward"
            ? "forward"
            : "backward"
          : null,
      });
    }
  }

  const rowsPerRank: number[] = [];
  for (let r = 0; r < rankCount; r += 1) rowsPerRank.push((byRank.get(r) ?? []).length);

  return { nodes, edges, byId, rankCount, rowsPerRank, focalId: focal };
}

