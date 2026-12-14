"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatDurationSince, isoDateFromNow, parseLocalDate } from "@/lib/dates";
import { taskDisplayKey } from "@/lib/ids";
import {
  addDaysKey,
  barTooltip,
  buildTimeline,
  dayIndex,
  daysBetween,
  isWeekendKey,
} from "@/lib/timeline";
import { selectClass } from "@/lib/styles";
import { PRIORITY_TONE, PRIORITY_TONE_CLASS, PRIORITY_TONE_ICON_CLASS, taskMatchesQuery } from "@/lib/tasks";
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
  type TaskStatus,
} from "@/lib/types";
import { EmptyState } from "./empty-state";
import { PlanningFrame } from "./planning-frame";
import { GanttIcon } from "./icons";
import { PRIORITY_META, PriorityIcon } from "./priority-icon";
import { StatusIcon } from "./status-icon";
import { TaskPanelSlideOver } from "./task-panel-slide-over";
import { type TaskPanelHandlers } from "./task-context-pane";

const GUTTER_W = 320; // E30.3: widened 264 -> 320 (more room for task names)
/** E24.3: per-day columns wide enough for date + weekday labels. */
const DAY_W = 44;
const ROW_H = 40;
/** Per-day header height: date number over weekday letter. */
const HEADER_H = 44;
const DOW = ["S", "M", "T", "W", "T", "F", "S"];

/**
 * E35.1: hollow status bars - the bar's LENGTH is the estimate (workdays at
 * the member's capacity), and the in-bar fill is the ACTUAL work consumed so
 * far (done: frozen at completion; in-progress/paused: grows with elapsed
 * time; todo: none). The hollow shell keeps the status token (light fill +
 * border) so the e2e pins read it from the bar's className; the solid fill
 * carries the saturated status color (green = done, blue = in progress,
 * red = paused). The in-bar duration label uses text-tx1, which stays
 * high-contrast on the fill hues in both themes.
 */
function barHollowClass(status: TaskStatus): string {
  switch (status) {
    case "todo":
      return "border-status-todo/60 bg-status-todo/15";
    case "in_progress":
      return "border-status-in-progress/60 bg-status-in-progress/15";
    case "paused":
      return "border-status-paused/60 bg-status-paused/15";
    case "done":
      return "border-status-done/60 bg-status-done/15";
  }
}

function barFillClass(status: TaskStatus): string {
  switch (status) {
    case "todo":
      return "bg-status-todo/70";
    case "in_progress":
      return "bg-status-in-progress/80";
    case "paused":
      return "bg-status-paused/70";
    case "done":
      return "bg-status-done/60";
  }
}

interface TimelineViewProps {
  /** In-scope tasks (project-filtered) rendered as rows. */
  tasks: Task[];
  /** All workspace tasks - resolves prerequisite due dates. */
  allTasks: Task[];
  /** All members - resolves assignee names in the context panel. */
  members: Member[];
  /** All stories - the story filter's options + the slide-over's panel. */
  stories: Story[];
  /** View search (E9.1): filters rows by title or namespace key. */
  search?: string;
  /** E29.1: full TaskPanelSlideOver wiring (shared with the board). */
  projects: Project[];
  activities: ActivityEvent[];
  labels: Label[];
  comments: TaskComment[];
  reactions: CommentReaction[];
  /** One shared TaskPanelHandlers object (E27.3) - the panel's mutation +
      navigation paths. */
  panelHandlers: TaskPanelHandlers;
}

/**
 * Gantt-style timeline (PV 4.8, reworked in E24.3): per-day axis (date +
 * weekday letter per column), day grid, a today line only when the fitted
 * range actually contains today, sticky gutter, a story filter, solid
 * status bars with in-bar time-in-status, and derived spans (no start
 * dates exist in the model). The elbow connectors are gone - dense vertical
 * elbows read as noise, and the Dependencies view is the dedicated
 * dependency surface. Re-renders on every snapshot change, so status moves
 * are visible without a reload.
 */
export function TimelineView({
  tasks,
  allTasks,
  members,
  stories,
  search = "",
  projects,
  activities,
  labels,
  comments,
  reactions,
  panelHandlers,
}: TimelineViewProps) {
  // View search (E9.1): rows by title/key. allTasks stays unfiltered so the
  // date range and prerequisite due-date resolution are search-stable.
  const searchedTasks = useMemo(
    () => tasks.filter((task) => taskMatchesQuery(task, search)),
    [tasks, search],
  );
  // E24.3: story filter (single-select, the Dependencies filter's control).
  // The model - and its auto-fitted date range - re-derives from the
  // filtered rows.
  const [storyId, setStoryId] = useState<string | null>(null);
  const storyFiltered = useMemo(
    () => (storyId ? searchedTasks.filter((task) => task.storyId === storyId) : searchedTasks),
    [searchedTasks, storyId],
  );
  // E35.1: members supply each bar's workday length (the hollow span scales
  // from the member's capacityHoursPerDay); the in-progress fill tracks the
  // render clock, so it refreshes with every snapshot re-render.
  const model = useMemo(
    () => buildTimeline(storyFiltered, allTasks, members),
    [storyFiltered, allTasks, members],
  );
  const days = useMemo(
    () => Array.from({ length: model.dayCount }, (_, i) => addDaysKey(model.rangeStart, i)),
    [model]
  );
  // Today's position WITHOUT clamping: when the auto-fitted range starts in
  // the future (or today has passed the range), -1 hides the line and the
  // header accent instead of painting a false "today" on the edge column.
  const todayKey = isoDateFromNow(0);
  const todayOffset = daysBetween(model.rangeStart, todayKey);
  const todayIndex = todayOffset === null ? -1 : todayOffset;
  const todayVisible = todayIndex >= 0 && todayIndex < model.dayCount;
  const trackW = model.dayCount * DAY_W;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  // Row selection keyboard (P4): j/k (and arrows) move, Enter opens the
  // context panel, Esc clears. Guarded while typing or while the panel is
  // open (the panel owns Esc).
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (openId) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("input, textarea, select, [contenteditable]")
      ) {
        return;
      }
      const rows = model.rows;
      if (rows.length === 0) return;
      const current = selectedId ? rows.findIndex((r) => r.task.id === selectedId) : -1;
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        const next = current === -1 ? 0 : Math.min(rows.length - 1, current + 1);
        setSelectedId(rows[next].task.id);
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        const prev = current === -1 ? rows.length - 1 : Math.max(0, current - 1);
        setSelectedId(rows[prev].task.id);
      } else if (event.key === "Enter" && selectedId) {
        setOpenId(selectedId);
      } else if (event.key === "Escape") {
        setSelectedId(null);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [model.rows, selectedId, openId]);

  const selectedRow = selectedId
    ? (model.rows.find((row) => row.task.id === selectedId) ?? null)
    : null;
  const openTask = openId ? (allTasks.find((task) => task.id === openId) ?? null) : null;

  // Land on the today line when the chart first gets rows (the auto-fitted
  // range can span many weeks of historical tasks, so the left edge would
  // otherwise be the disorienting place to open the view). Mirrors the
  // Dependencies view's focal auto-scroll.
  const scrollerRef = useRef<HTMLDivElement>(null);
  const hasRows = model.rows.length > 0;
  useEffect(() => {
    if (!hasRows) return;
    const scroller = scrollerRef.current;
    if (!scroller || !todayVisible) return;
    scroller.scrollTo({
      left: Math.max(0, GUTTER_W + (todayIndex + 0.5) * DAY_W - scroller.clientWidth / 2),
    });
  }, [hasRows, todayVisible, todayIndex]);

  return (
    // E30.3: the timeline renders inside the shared PlanningFrame (E30.1) -
    // the two description lines above the filter are gone (the filter row
    // becomes the frame's toolbar), the chart sits in the shared outer
    // container, and the task-name gutter widens (GUTTER_W 264 -> 320).
    <>
      <PlanningFrame
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="timeline-story-filter" className="sr-only">
              Filter by story
            </label>
            <select
              id="timeline-story-filter"
              className={`${selectClass} w-64 max-w-full`}
              value={storyId ?? ""}
              onChange={(event) => setStoryId(event.target.value || null)}
            >
              <option value="">All stories</option>
              {stories.map((story) => (
                <option key={story.id} value={story.id}>
                  {story.name}
                </option>
              ))}
            </select>
            <span className="text-[11px] tabular-nums text-tx3">
              {model.rows.length} task{model.rows.length === 1 ? "" : "s"}
            </span>
          </div>
        }
      >
      <h1 className="text-2xl font-semibold tracking-tight text-tx1 md:hidden">Timeline</h1>

      {model.rows.length === 0 ? (
        <EmptyState
          className="h-full"
          icon={<GanttIcon className="h-5 w-5" />}
          text={
            search.trim() !== ""
              ? `No tasks match “${search.trim()}”.`
              : storyId
                ? "No tasks in this story."
                : "No tasks in this scope."
          }
        />
      ) : (
        <div ref={scrollerRef} className="h-full overflow-x-auto">
          <div className="relative" style={{ width: GUTTER_W + trackW }}>
            {/* Day grid + weekend shading + today line (behind the rows). */}
            <div
              className="absolute inset-y-0"
              style={{ left: GUTTER_W, width: trackW }}
              aria-hidden="true"
            >
              {days.map((key, i) =>
                isWeekendKey(key) ? (
                  <div
                    key={`weekend-${key}`}
                    className="absolute inset-y-0 bg-surface-hover/40"
                    style={{ left: i * DAY_W, width: DAY_W }}
                  />
                ) : null
              )}
              {days.map((key, i) => (
                <div
                  key={key}
                  className={`absolute inset-y-0 w-px ${isWeekendKey(key) ? "bg-hairline" : "bg-hairline/50"}`}
                  style={{ left: i * DAY_W }}
                />
              ))}
              {todayVisible && (
                <div
                  className="absolute inset-y-0 w-px bg-accent"
                  style={{ left: (todayIndex + 0.5) * DAY_W }}
                />
              )}
            </div>

            {/*
              Per-day axis header (E24.3): date number over weekday letter in
              each column, today accented - the reference's axis. The gutter
              cell is the sticky anchor.
            */}
            {/*
               E36.2: the row is `sticky top-0` with an opaque bg-bg, so the
               date axis stays pinned while rows scroll vertically
               (overflow-x-auto makes the scroller a two-axis scrollport).
               z-30 sits above the rows' z-10 gutters and the bars; the
               corner cell's sticky left-0 (inside this stacking context)
               keeps it fixed on BOTH axes when both scroll.
            */}
            <div
              className="sticky top-0 z-30 flex border-b border-hairline bg-bg"
              style={{ height: HEADER_H }}
            >
              <div
                className="sticky left-0 z-10 flex h-full items-center border-r border-hairline bg-bg pr-2 text-[10px] tabular-nums text-tx4"
                style={{ width: GUTTER_W }}
              >
                {model.rows.length} task{model.rows.length === 1 ? "" : "s"}
              </div>
              <div className="relative h-full" style={{ width: trackW }}>
                {days.map((key, i) => {
                  const today = i === todayIndex;
                  const dayDate = parseLocalDate(key);
                  const dow = dayDate ? DOW[dayDate.getDay()] : " ";
                  return (
                    <div
                      key={key}
                      className="absolute flex h-full flex-col items-center justify-center gap-0.5"
                      style={{ left: i * DAY_W, width: DAY_W }}
                    >
                      <span
                        className={`rounded px-1 text-[11px] font-medium leading-4 tabular-nums ${
                          today ? "bg-accent/25 text-accent" : "text-tx3"
                        }`}
                      >
                        {parseInt(key.slice(8), 10)}
                      </span>
                      <span
                        className={`text-[10px] leading-4 ${
                          today ? "text-accent/80" : "text-tx4"
                        }`}
                      >
                        {dow}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Rows: sticky gutter + bar track. */}
            {model.rows.map((row) => {
              const startIdx = dayIndex(row.start, model.rangeStart, model.dayCount);
              const endIdx = dayIndex(row.end, model.rangeStart, model.dayCount);
              const width = (endIdx - startIdx + 1) * DAY_W - 2;
              const done = row.task.status === "done";
              const selected = row.task.id === selectedId;
              return (
                <div
                  key={row.task.id}
                  onClick={() => {
                    setSelectedId(row.task.id);
                    setOpenId(row.task.id);
                  }}
                  className={`group relative flex cursor-pointer items-center border-b border-hairline/50 ${selected ? "bg-accent-soft/40" : ""}`}
                  style={{ height: ROW_H }}
                >
                  <div
                    className={`sticky left-0 z-10 flex h-full items-center gap-2 border-r border-hairline pr-3 transition-colors group-hover:bg-surface-hover ${selected ? "bg-surface-hover" : "bg-bg"}`}
                    style={{ width: GUTTER_W }}
                  >
                    <StatusIcon status={row.task.status} className="h-3.5 w-3.5" />
                    <span className="whitespace-nowrap text-[11px] tabular-nums text-tx3">
                      {taskDisplayKey(row.task.id)}
                    </span>
                    {/* E36.2: the color-coded priority chip (tinted bg +
                        colored glyph, neutral label). shrink-0: at 390px the
                        title truncates but the chip survives. */}
                    <span
                      title={`Priority: ${PRIORITY_META[row.task.priority].label}`}
                      className={`flex h-[18px] shrink-0 items-center gap-1 rounded border border-hairline px-1.5 text-[10px] font-medium text-tx1 ${PRIORITY_TONE_CLASS[PRIORITY_TONE[row.task.priority]]}`}
                    >
                      <PriorityIcon
                        priority={row.task.priority}
                        className={`h-3 w-3 ${PRIORITY_TONE_ICON_CLASS[PRIORITY_TONE[row.task.priority]]}`}
                      />
                      {PRIORITY_META[row.task.priority].label}
                    </span>
                    <span className={`truncate text-[12px] ${done ? "text-tx3" : "text-tx1"}`}>
                      {row.task.title}
                    </span>
                  </div>
                  <div
                    className="relative h-full transition-colors group-hover:bg-surface-hover/50"
                    style={{ width: trackW }}
                  >
                    <div
                      className={`absolute top-1/2 flex h-[18px] -translate-y-1/2 items-center justify-end overflow-hidden rounded border transition group-hover:brightness-110 ${barHollowClass(row.task.status)} ${row.conflict ? "ring-1 ring-warning/60" : selected ? "ring-1 ring-accent/60" : ""}`}
                      data-task-id={row.task.id}
                      style={{ left: startIdx * DAY_W + 1, width }}
                      title={barTooltip(row)}
                    >
                      {/* E35.1: the ACTUAL work - a right-anchored (due-date
                          end) fill of the hollow estimate, in the status
                          color. Width 0 for todo (no work yet). */}
                      {row.fill > 0 && (
                        <div
                          aria-hidden="true"
                          className={`absolute inset-y-0 right-0 ${barFillClass(row.task.status)}`}
                          style={{ width: `${row.fill * 100}%` }}
                        />
                      )}
                      {width >= 44 && (
                        <span className="relative px-1.5 text-[10px] font-medium leading-none tabular-nums text-tx1">
                          {formatDurationSince(row.task.statusChangedAt)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="sr-only" aria-live="polite">
        {selectedRow
          ? `${taskDisplayKey(selectedRow.task.id)} ${selectedRow.task.title}, ${statusLabel(selectedRow.task.status)} — row ${
              model.rows.findIndex((row) => row.task.id === selectedRow.task.id) + 1
            } of ${model.rows.length}`
          : ""}
      </div>

      </PlanningFrame>

      {/* E29.1: row click opens the shared task slide-over - the full
          TaskPanel, the same right pane the board and list use. */}
      {openTask && (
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
      )}
    </>
  );
}
