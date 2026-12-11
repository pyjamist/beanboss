"use client";

import { useMemo, useState } from "react";
import { DAY_MS, formatDueDate, isoDateFromNow, parseLocalDate, toDateKey } from "@/lib/dates";
import { buildGraph } from "@/lib/graph";
import { taskMatchesQuery } from "@/lib/tasks";
import { selectClass } from "@/lib/styles";
import type { Project, Task } from "@/lib/types";
import { EmptyState } from "./empty-state";
import { GraphIcon } from "./icons";

// E33.1: the throughput graph moved out of the Planning group and into the
// Dashboard - the section renders between the two card rows (the summary
// tiles and Up next / Recent activity). It is the old GraphView resized to
// fit: every data element is kept (total/done/open chips, % complete bar,
// cumulative created + done series, Today marker, dashed velocity forecast
// with projected date, the created/velocity/forecast legend stats, and the
// project filter); only the geometry shrank.
const W = 1000;
const H = 190;
const PAD_L = 36;
const PAD_R = 16;
const PAD_T = 24;
const PAD_B = 26;

function dayOffset(from: string, to: string): number {
  const a = parseLocalDate(from);
  const b = parseLocalDate(to);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / DAY_MS);
}

function plusDays(key: string, days: number): string {
  const date = parseLocalDate(key);
  return date ? toDateKey(new Date(date.getTime() + days * DAY_MS)) : key;
}

export function DashboardGraph({
  tasks,
  projects,
  search = "",
}: {
  /** In-scope (sidebar-project-filtered) tasks - the series source. */
  tasks: Task[];
  /** All workspace projects - the filter's option list (the dashboard is
      already project-scoped, so the filter narrows within the scope). */
  projects: Project[];
  /** View search; the dashboard's topbar search is hidden, so this is "" in
      practice - kept for parity with the other view filters. */
  search?: string;
}) {
  const [projectId, setProjectId] = useState<string | null>(null);
  const searchedTasks = useMemo(
    () =>
      tasks.filter(
        (task) => taskMatchesQuery(task, search) && (!projectId || task.projectId === projectId),
      ),
    [tasks, search, projectId],
  );
  const model = useMemo(() => buildGraph(searchedTasks), [searchedTasks]);

  const emptyText =
    search.trim() !== ""
      ? `No tasks match “${search.trim()}”.`
      : projectId
        ? "No tasks in this project."
        : "No tasks to graph.";

  const geometry = useMemo(() => {
    if (model.points.length === 0) return null;
    const today = isoDateFromNow(0);
    const start = model.points[0].day;
    const end =
      model.forecast && model.forecast.projectedDay > today
        ? model.forecast.projectedDay
        : today;
    const span = Math.max(1, dayOffset(start, end));
    const yMax = Math.max(model.total, 1);
    const innerW = W - PAD_L - PAD_R;
    const innerH = H - PAD_T - PAD_B;
    const x = (day: string) => PAD_L + (dayOffset(start, day) / span) * innerW;
    const y = (value: number) => PAD_T + (1 - value / yMax) * innerH;
    const yTicks: number[] = [];
    for (let v = 0; v <= yMax; v += Math.max(1, Math.ceil(yMax / 4))) yTicks.push(v);
    return { today, start, end, span, yMax, x, y, yTicks };
  }, [model]);

  const pct = model.total === 0 ? 0 : Math.round((model.done / model.total) * 100);

  return (
    <section
      aria-labelledby="dashboard-graph-title"
      className="rounded-lg border border-hairline bg-surface/60 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="dashboard-graph-title" className="text-[13px] font-semibold text-tx1">
          Throughput
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="graph-project-filter" className="sr-only">
            Filter by project
          </label>
          <select
            id="graph-project-filter"
            className={`${selectClass} w-56 max-w-full`}
            value={projectId ?? ""}
            onChange={(event) => setProjectId(event.target.value || null)}
          >
            <option value="">All projects</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <span className="text-[11px] tabular-nums text-tx3">
            {searchedTasks.length} task{searchedTasks.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>

      {searchedTasks.length === 0 || !geometry ? (
        <EmptyState
          className="mt-4"
          compact
          icon={<GraphIcon className="h-4 w-4" />}
          text={emptyText}
        />
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="rounded border border-hairline bg-surface px-2.5 py-1 text-[11px] tabular-nums text-tx2">
                {model.total} total
              </span>
              <span className="rounded border border-hairline bg-surface px-2.5 py-1 text-[11px] tabular-nums text-tx2">
                {model.done} done
              </span>
              <span className="rounded border border-hairline bg-surface px-2.5 py-1 text-[11px] tabular-nums text-tx2">
                {model.open} open
              </span>
            </div>
            <div className="flex items-center gap-2">
              <div className="h-1 w-28 overflow-hidden rounded-full bg-hairline">
                <div className="h-full rounded-full bg-status-done" style={{ width: `${pct}%` }} />
              </div>
              <span className="text-[11px] tabular-nums text-tx2">{pct}% complete</span>
            </div>
          </div>

          {(() => {
            const createdPath = model.points
              .map((p) => `${geometry.x(p.day)},${geometry.y(p.total)}`)
              .join(" ");
            const donePath = model.points
              .map((p) => `${geometry.x(p.day)},${geometry.y(p.done)}`)
              .join(" ");
            const lastPoint = model.points[model.points.length - 1];
            const forecastEnd = model.forecast
              ? { x: geometry.x(model.forecast.projectedDay), y: geometry.y(model.total) }
              : null;
            const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) =>
              plusDays(geometry.start, Math.round(f * geometry.span)),
            );
            return (
              <>
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  className="mt-3 h-auto w-full"
                  role="img"
                  aria-label="Project graph: task throughput over time"
                >
                  {geometry.yTicks.map((v) => (
                    <g key={v}>
                      <line
                        x1={PAD_L}
                        x2={W - PAD_R}
                        y1={geometry.y(v)}
                        y2={geometry.y(v)}
                        className="stroke-hairline"
                        strokeWidth="1"
                        strokeOpacity="0.5"
                        vectorEffect="non-scaling-stroke"
                      />
                      <text
                        x={PAD_L - 8}
                        y={geometry.y(v) + 3.5}
                        textAnchor="end"
                        className="fill-tx4 text-[10px]"
                      >
                        {v}
                      </text>
                    </g>
                  ))}

                  {xTicks.map((day, i) => (
                    <text
                      key={i}
                      x={geometry.x(day)}
                      y={H - 8}
                      textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}
                      className="fill-tx4 text-[10px]"
                    >
                      {formatDueDate(day)}
                    </text>
                  ))}

                  <polyline
                    points={createdPath}
                    fill="none"
                    className="stroke-tx4"
                    strokeWidth="1.5"
                    strokeOpacity="0.7"
                    vectorEffect="non-scaling-stroke"
                  />
                  <polyline
                    points={donePath}
                    fill="none"
                    className="stroke-status-done"
                    strokeWidth="1.5"
                    vectorEffect="non-scaling-stroke"
                  />
                  <circle
                    cx={geometry.x(lastPoint.day)}
                    cy={geometry.y(lastPoint.done)}
                    r="3"
                    className="fill-status-done"
                  />

                  {/* Today marker drawn above the series so it is never occluded. */}
                  <line
                    x1={geometry.x(geometry.today)}
                    x2={geometry.x(geometry.today)}
                    y1={PAD_T - 10}
                    y2={H - PAD_B}
                    className="stroke-border-strong"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                  />
                  <text
                    x={geometry.x(geometry.today)}
                    y={PAD_T - 13}
                    textAnchor="middle"
                    className="fill-tx3 text-[10px] font-medium"
                  >
                    Today
                  </text>

                  {forecastEnd && model.forecast && (
                    <g>
                      <line
                        x1={geometry.x(lastPoint.day)}
                        y1={geometry.y(lastPoint.done)}
                        x2={forecastEnd.x}
                        y2={forecastEnd.y}
                        className="stroke-accent"
                        strokeWidth="1.5"
                        strokeDasharray="5 4"
                        vectorEffect="non-scaling-stroke"
                      />
                      <circle cx={forecastEnd.x} cy={forecastEnd.y} r="3" className="fill-accent" />
                      <text
                        x={forecastEnd.x - 8}
                        y={forecastEnd.y - 8}
                        textAnchor="end"
                        className="fill-accent text-[10px] font-medium"
                      >
                        {formatDueDate(model.forecast.projectedDay)}
                      </text>
                    </g>
                  )}
                </svg>
                <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-tx3">
                  <span>
                    Created <span className="tabular-nums text-tx2">{model.total}</span> over{" "}
                    <span className="tabular-nums text-tx2">
                      {dayOffset(geometry.start, geometry.today) + 1}
                    </span>{" "}
                    days
                  </span>
                  <span>
                    Velocity{" "}
                    <span className="tabular-nums text-tx2">
                      {model.velocityPerDay !== null
                        ? `${model.velocityPerDay.toFixed(1)}/day`
                        : "—"}
                    </span>{" "}
                    (14-day window)
                  </span>
                  {model.complete ? (
                    <span className="text-status-done">All tasks complete</span>
                  ) : model.forecast ? (
                    <span>
                      Forecast{" "}
                      <span className="tabular-nums text-tx2">
                        {formatDueDate(model.forecast.projectedDay)}
                      </span>{" "}
                      (in{" "}
                      <span className="tabular-nums text-tx2">
                        {model.forecast.daysFromToday}
                      </span>{" "}
                      days)
                    </span>
                  ) : (
                    <span>Forecast —</span>
                  )}
                </div>
              </>
            );
          })()}
        </>
      )}
    </section>
  );
}
