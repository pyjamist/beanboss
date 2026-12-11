"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { displayKey } from "@/lib/ids";
import { buildDepGraph, edgeLaneOffset, edgePathD, type DepNode } from "@/lib/dep-graph";
import { selectClass } from "@/lib/styles";
import { taskMatchesQuery } from "@/lib/tasks";
import {
  statusLabel,
  type ActivityEvent,
  type CommentReaction,
  type Label,
  type Member,
  type Project,
  type Story,
  type Task,
  type TaskComment,
} from "@/lib/types";
import { EmptyState } from "./empty-state";
import { DependenciesIcon } from "./icons";
import { PlanningFrame } from "./planning-frame";
import { StatusIcon } from "./status-icon";
import { TaskPanelSlideOver } from "./task-panel-slide-over";
import { type TaskPanelHandlers } from "./task-context-pane";

// E31.1: more square nodes (taller, narrower) with a 2-line title wrap.
const NODE_W = 156;
const NODE_H = 72;
const GAP_X = 56;
const GAP_Y = 18;
const PAD = 24;

interface DependencyViewProps {
  /** In-scope (project-filtered) tasks - the default view's open set. */
  tasks: Task[];
  /** All workspace tasks - resolves closure members outside the scope. */
  allTasks: Task[];
  /** All members - resolves assignee names in the context slide-over. */
  members: Member[];
  /** View search (E9.1): filters the open set by title or BB-… key. */
  search?: string;
  /** E29.1: full TaskPanelSlideOver wiring (shared with the board). */
  projects: Project[];
  stories: Story[];
  activities: ActivityEvent[];
  labels: Label[];
  comments: TaskComment[];
  reactions: CommentReaction[];
  /** One shared TaskPanelHandlers object (E27.3) - the panel's mutation +
      navigation paths. */
  panelHandlers: TaskPanelHandlers;
}

function nodeClass(node: DepNode): string {
  const base =
    "absolute flex cursor-pointer flex-col justify-center gap-1 rounded-lg border px-3 text-left transition-all duration-150 hover:border-hairline-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";
  // Every neutral fill is OPAQUE (E23.1): edges route in the column gaps and
  // paint under the nodes, so nothing may show through a node - the old
  // transparent context fills let long edges visibly pass through and read as
  // phantom connections. Context dimming moves to muted text tones (in the
  // node render), not element opacity. E24.2: neutral fills step up to
  // surface-raised (--bb-surface-raised) - the graph canvas is sunken
  // (--bb-surface-sunken, equal to the app bg in light), so a raised fill
  // keeps a visible node-vs-canvas step in both themes.
  let tone = "border-hairline bg-surface-hover";
  if (!node.role && node.kind === "context") {
    tone = "border-dashed border-hairline bg-surface-hover";
  }
  if (node.role === "focal") {
    tone = "border-accent bg-accent-soft ring-1 ring-inset ring-accent/30";
  } else if (node.role === "backward") {
    tone = node.kind === "context" ? "border-accent/40 bg-surface" : "border-accent/40 bg-accent-soft";
  } else if (node.role === "forward") {
    tone = "border-hairline-strong bg-surface";
  }
  return `${base} ${tone}`;
}

/**
 * The Planning "Dependencies" view (E22.1): the prerequisite DAG as a
 * hand-rolled SVG flow graph (ADR-6 - no new runtime deps). E31.1: the scope
 * filter offers "All tasks" (default) and "All Todo and In Progress tasks";
 * focal mode isolates one task's full transitive backward + forward closure.
 * The canvas sits on the dedicated --bb-canvas step with a dotted grid
 * (E33.2) - distinct from the app bg and the frame in both themes - so nodes
 * (surface-hover) and hairline-strong edges keep contrast. Node click opens
 * the context slide-over (direction B). Pure re-render of `buildDepGraph`
 * output, so status moves repaint without a reload.
 */
export function DependencyView({
  tasks,
  allTasks,
  members,
  search = "",
  projects,
  stories,
  activities,
  labels,
  comments,
  reactions,
  panelHandlers,
}: DependencyViewProps) {
  const searched = useMemo(
    () => tasks.filter((task) => taskMatchesQuery(task, search)),
    [tasks, search],
  );
  // E31.1 scope modes: "all" = every in-scope task; "open" = the todo +
  // in_progress pair (done/paused prerequisites render as context nodes).
  const [scope, setScope] = useState<"all" | "open">("all");
  const openStatuses = useMemo<readonly Task["status"][]>(
    () =>
      scope === "all"
        ? (["todo", "in_progress", "paused", "done"] as const)
        : (["todo", "in_progress"] as const),
    [scope],
  );
  const scopedTasks = useMemo(
    () => searched.filter((t) => openStatuses.includes(t.status)),
    [searched, openStatuses],
  );

  const [focalId, setFocalId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // The focal must stay within the current scope set - if navigation, search,
  // or a scope switch drops it, fall back to the default view.
  const focal = focalId && scopedTasks.some((t) => t.id === focalId) ? focalId : null;

  const model = useMemo(
    () => buildDepGraph(searched, allTasks, focal, openStatuses),
    [searched, allTasks, focal, openStatuses],
  );
  const openTask = openId ? (allTasks.find((t) => t.id === openId) ?? null) : null;
  const xOf = (rank: number) => PAD + rank * (NODE_W + GAP_X);

  // E23.1 traceability: hovering a node highlights its incident edges and
  // dims everything else - the "which edge is this" affordance.
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [edgeTip, setEdgeTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const neighbors = useMemo(() => {
    if (hoverId === null) return null;
    const set = new Set<string>([hoverId]);
    for (const edge of model.edges) {
      if (edge.from === hoverId) set.add(edge.to);
      if (edge.to === hoverId) set.add(edge.from);
    }
    return set;
  }, [hoverId, model]);

  // E23.1 lane routing: each edge's vertical connector sits in the gap after
  // its source column (never inside a column) with centered 4px offsets, so
  // parallel edges form a ladder. The old midX = (sx+tx)/2 routing landed
  // inside intermediate columns for rank-gap>=2 edges and read as phantom
  // edges to unrelated nodes.
  const laneXOf = useMemo(() => {
    const ranks = new Map(model.edges.map((e) => [e.key, model.byId.get(e.from)?.rank ?? 0]));
    const counts = new Map<number, number>();
    for (const rank of ranks.values()) counts.set(rank, (counts.get(rank) ?? 0) + 1);
    const index = new Map<number, number>();
    const out = new Map<string, number>();
    for (const edge of model.edges) {
      const rank = ranks.get(edge.key) ?? 0;
      const count = counts.get(rank) ?? 1;
      const idx = index.get(rank) ?? 0;
      index.set(rank, idx + 1);
      const colRight = PAD + rank * (NODE_W + GAP_X) + NODE_W;
      const x = colRight + GAP_X / 2 + edgeLaneOffset(idx, count);
      // The vertical may also not enter the target's arrowhead region
      // (endX = tx-7): with adjacent columns the gap's right clamp alone can
      // overshoot by one lane of offset under heavy parallelism.
      const tx = xOf(model.byId.get(edge.to)?.rank ?? rank + 1);
      out.set(edge.key, Math.max(colRight + 6, Math.min(colRight + GAP_X - 6, tx - 9, x)));
    }
    return out;
  }, [model]);

  // Keep the focal node in view: closures can span many columns, and the
  // roots render first - without this, the selected node can sit off-screen.
  const scrollerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (!focal) {
      scroller.scrollTo({ left: 0 });
      return;
    }
    const node = model.byId.get(focal);
    if (!node) return;
    scroller.scrollTo({ left: Math.max(0, PAD + node.rank * (NODE_W + GAP_X) - 60) });
  }, [focal, model]);

  // E24.2: the canvas fills the measured scroller height (growing to the
  // content height when the graph is taller), and each rank's rows are evenly
  // distributed across the canvas with the node centered in its band -
  // sports-bracket vertical alignment (replacing the top-stacked PAD + row
  // spacing). Edges and lane clamps follow the node centers, so no new
  // routing is needed.
  // E33.2: the scroller is h-full - the PlanningFrame content div is a
  // determinate-height flex item, and the scroller is its only child, so
  // h-full gives it the frame's exact height. (The old flex-1/min-h-0 did
  // nothing: the content div is not a flex container, so the scroller grew to
  // the content height and the frame's overflow-hidden clipped the overflow -
  // no vertical scrollbar ever appeared and the horizontal one sat off-screen
  // at the bottom of the content-height box.) With a determinate height both
  // overflow-auto axes work, and viewH below measures the true visible height.
  const [viewH, setViewH] = useState(0);
  // Re-attach when the scroller (re)appears - it only renders for a non-empty
  // graph, so the observer must not be bound once at mount.
  const isEmptyGraph = model.nodes.length === 0;
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    setViewH(scroller.clientHeight);
    const ro = new ResizeObserver(() => setViewH(scroller.clientHeight));
    ro.observe(scroller);
    return () => ro.disconnect();
  }, [isEmptyGraph]);

  const maxRows = model.rowsPerRank.length > 0 ? Math.max(...model.rowsPerRank) : 0;
  const width = model.rankCount === 0 ? 0 : PAD * 2 + model.rankCount * (NODE_W + GAP_X) - GAP_X;
  const contentH = maxRows === 0 ? 0 : PAD * 2 + maxRows * (NODE_H + GAP_Y) - GAP_Y;
  const height = Math.max(contentH, viewH);
  const yOf = (rank: number, row: number) => {
    const rowsInRank = model.rowsPerRank[rank] ?? 1;
    const usable = Math.max(height - PAD * 2, NODE_H);
    const band = usable / rowsInRank;
    return PAD + row * band + (band - NODE_H) / 2;
  };

  // E30.5: the filter row moves into the shared PlanningFrame's toolbar -
  // the same pattern as the Timeline story filter and the Graph project
  // filter, so the four Planning views share one frame geometry.
  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor="dep-filter" className="sr-only">
        Filter to a task
      </label>
      <select
        id="dep-filter"
        className={`${selectClass} w-64 max-w-full`}
        value={focal ?? scope}
        onChange={(event) => {
          const value = event.target.value;
          if (value === "all" || value === "open") {
            setScope(value);
            setFocalId(null);
          } else {
            setFocalId(value || null);
          }
        }}
      >
        <option value="all">All tasks</option>
        <option value="open">All Todo and In Progress tasks</option>
        {scopedTasks.map((t) => (
          <option key={t.id} value={t.id}>
            {displayKey(t.id, "BB")} · {t.title}
          </option>
        ))}
      </select>
      <span className="text-[11px] tabular-nums text-tx3">
        {model.nodes.length} task{model.nodes.length === 1 ? "" : "s"} · {model.edges.length} edge
        {model.edges.length === 1 ? "" : "s"}
      </span>
      {focal ? (
        <span className="flex items-center gap-3 text-[10px] text-tx3">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded bg-accent/50" aria-hidden="true" />
            prerequisite
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded bg-hairline-strong" aria-hidden="true" />
            dependent
          </span>
        </span>
      ) : null}
    </div>
  );

  if (searched.length === 0) {
    return (
      <>
        <PlanningFrame toolbar={toolbar}>
          <h1 className="text-2xl font-semibold tracking-tight text-tx1 md:hidden">Dependencies</h1>
          <EmptyState
            className="h-full"
            icon={<DependenciesIcon className="h-5 w-5" />}
            text={
              search.trim() !== "" ? `No tasks match “${search.trim()}”.` : "No tasks in this scope."
            }
          />
        </PlanningFrame>
      </>
    );
  }

  return (
    <>
      <PlanningFrame toolbar={toolbar}>
      <h1 className="text-2xl font-semibold tracking-tight text-tx1 md:hidden">Dependencies</h1>

      {/* E33.2: the canvas sits on the dedicated --bb-canvas step with a
          16px dot grid - visibly distinct from both the app bg and the white
          frame in both themes, while the raised node fills (surface-hover /
          accent-soft) and hairline-strong edges keep their contrast (E23.1's
          opaque-node invariant is untouched). h-full + overflow-auto: the
          canvas is a real two-axis scroll surface (see the E33.2 note above). */}
      <div
        ref={scrollerRef}
        className="canvas-dot-grid h-full overflow-auto bg-canvas"
      >
        <div ref={innerRef} className="relative" style={{ width, height }}>
          <svg
            aria-label="Dependency graph"
            width={width}
            height={height}
            className="absolute inset-0"
          >
            {model.edges.map((edge) => {
              const from = model.byId.get(edge.from);
              const to = model.byId.get(edge.to);
              if (!from || !to) return null;
              const sx = xOf(from.rank) + NODE_W;
              const sy = yOf(from.rank, from.row) + NODE_H / 2;
              const tx = xOf(to.rank);
              const ty = yOf(to.rank, to.row) + NODE_H / 2;
              const d = edgePathD(sx, sy, tx, ty, laneXOf.get(edge.key) ?? sx + GAP_X / 2);
              const fromKey = displayKey(edge.from, "BB");
              const toKey = displayKey(edge.to, "BB");
              const incident = hoverId !== null && (edge.from === hoverId || edge.to === hoverId);
              const dimmed = hoverId !== null && !incident;
              const stroke = incident
                ? "stroke-accent"
                : edge.direction === "backward"
                  ? "stroke-accent/50"
                  : "stroke-hairline-strong";
              const fill = incident
                ? "fill-accent"
                : edge.direction === "backward"
                  ? "fill-accent/50"
                  : "fill-hairline-strong";
              return (
                <g
                  key={edge.key}
                  style={{ opacity: dimmed ? 0.12 : 1, transition: "opacity 120ms ease" }}
                >
                  <path d={d} className={stroke} strokeWidth={incident ? 2 : 1.5} fill="none" />
                  <polygon
                    points={`${tx - 7},${ty - 4} ${tx - 1},${ty} ${tx - 7},${ty + 4}`}
                    className={fill}
                  />
                  {/* Edges are 1.5px and unhoverable without a fat target; the
                      invisible 12px hit path + tooltip names the exact
                      relationship (E23.1 traceability). */}
                  <path
                    d={d}
                    stroke="transparent"
                    strokeWidth={12}
                    fill="none"
                    style={{ pointerEvents: "stroke", cursor: "help" }}
                    onMouseMove={(event) => {
                      const rect = innerRef.current?.getBoundingClientRect();
                      if (!rect) return;
                      setEdgeTip({
                        x: event.clientX - rect.left,
                        y: event.clientY - rect.top,
                        text: `${fromKey} -> ${toKey} - ${toKey} waits on ${fromKey}`,
                      });
                    }}
                    onMouseLeave={() => setEdgeTip(null)}
                  />
                </g>
              );
            })}
          </svg>
          {model.nodes.map((node) => (
            <button
              key={node.task.id}
              type="button"
              data-dep-node
              aria-label={`${displayKey(node.task.id, "BB")} ${node.task.title}`}
              title={`${displayKey(node.task.id, "BB")} — ${node.task.title} (${statusLabel(node.task.status)})`}
              onClick={() => setOpenId(node.task.id)}
              onMouseEnter={() => setHoverId(node.task.id)}
              onMouseLeave={() => setHoverId(null)}
              onFocus={() => setHoverId(node.task.id)}
              onBlur={() => setHoverId(null)}
              style={{
                left: xOf(node.rank),
                top: yOf(node.rank, node.row),
                width: NODE_W,
                height: NODE_H,
              }}
              className={`${nodeClass(node)} ${
                neighbors !== null && !neighbors.has(node.task.id) ? "opacity-50" : ""
              }`}
            >
              <span
                className={`flex items-center gap-1.5 text-[10px] tabular-nums ${
                  node.kind === "context" ? "text-tx4" : "text-tx3"
                }`}
              >
                <StatusIcon
                  status={node.task.status}
                  className={`h-3 w-3 shrink-0 ${node.kind === "context" ? "opacity-60" : ""}`}
                />
                {displayKey(node.task.id, "BB")}
              </span>
              {/* E31.1: 2-line wrap in the taller, narrower node box. */}
              <span
                className={`line-clamp-2 text-[12px] font-medium leading-[1.35] ${
                  node.kind === "context" ? "text-tx3" : "text-tx1"
                }`}
              >
                {node.task.title}
              </span>
            </button>
          ))}
          {edgeTip ? (
            <div
              role="tooltip"
              className="pointer-events-none absolute z-10 rounded-md border border-hairline bg-overlay px-2 py-1 text-[11px] tabular-nums text-tx2 shadow-pop"
              style={{ left: edgeTip.x + 14, top: edgeTip.y + 14 }}
            >
              {edgeTip.text}
            </div>
          ) : null}
        </div>
      </div>

      {/* E29.1: node click opens the shared task slide-over - the full
          TaskPanel, the same right pane the board and list use. */}
      {openTask ? (
        <TaskPanelSlideOver
          task={openTask}
          tasks={allTasks}
          projects={projects}
          stories={stories}
          members={members}
          activities={activities}
          labels={labels}
          comments={comments}
          reactions={reactions}
          panelHandlers={panelHandlers}
          onOpenTask={(task) => setOpenId(task.id)}
          onClose={() => setOpenId(null)}
        />
      ) : null}
      </PlanningFrame>
    </>
  );
}

