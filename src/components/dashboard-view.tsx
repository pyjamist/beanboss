"use client";

import { useState } from "react";
import { daysUntil, relativeTime } from "@/lib/dates";
import { taskDisplayKey } from "@/lib/ids";
import { CAPACITY_WINDOW_DAYS, unusedCapacity, velocityLastNDays } from "@/lib/capacity";
import { buttonGhost } from "@/lib/styles";
import { DUE_TONE_CLASS, dueInfo, sortByDueThenPriority } from "@/lib/tasks";
import type { ActivityEvent, Member, Project, Task } from "@/lib/types";
import { ActivityDot } from "./activity-dot";
import { DashboardGraph } from "./dashboard-graph";
import {
  ActivityIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  ClockIcon,
  FolderIcon,
  KanbanIcon,
  ListTodoIcon,
  ZapIcon,
} from "./icons";
import { EmptyState } from "./empty-state";
import { PriorityIcon } from "./priority-icon";
import { StatusIcon } from "./status-icon";
import { SummaryCard } from "./summary-card";

interface DashboardViewProps {
  tasks: Task[];
  /** Project-scoped project list (drives the Projects card). */
  projects: Project[];
  /** All workspace projects - the embedded graph's filter options (E33.1). */
  allProjects: Project[];
  /** Workspace members - the Unused-capacity roster (E33.6). */
  members: Member[];
  activity: ActivityEvent[];
  /** Navigate to the Kanban board page (the "Up next" shortcut). */
  onOpenBoard: () => void;
  /** Open a task's detail (edit) page - the "Up next" row click target. */
  onOpenTask: (task: Task) => void;
  /** Quick-create (the "Up next" empty-state action). */
  onNewTask: () => void;
}

const UPNEXT_PREVIEW = 3;
const ACTIVITY_PREVIEW = 5;

export function DashboardView({
  tasks,
  projects,
  allProjects,
  members,
  activity,
  onOpenBoard,
  onOpenTask,
  onNewTask,
}: DashboardViewProps) {
  const [showAllTasks, setShowAllTasks] = useState(false);
  const [showAllActivity, setShowAllActivity] = useState(false);

  const openTasks = tasks.filter((task) => task.status !== "done");
  const overdueCount = openTasks.filter((task) => (daysUntil(task.dueDate) ?? 0) < 0).length;
  const dueSoonCount = openTasks.filter((task) => {
    const days = daysUntil(task.dueDate);
    return days !== null && days >= 0 && days <= 7;
  }).length;
  const activeProjectCount = projects.filter((project) => project.status === "active").length;
  // E33.6 (E35.1: per-member capacity): the 7-day throughput + headroom
  // metrics (pure derivations from lib/capacity - completion =
  // statusChangedAt, one workday of the completed task's member).
  const velocity = velocityLastNDays(tasks, CAPACITY_WINDOW_DAYS);
  const capacity = unusedCapacity(tasks, members);
  // Per-member capacities can be fractional (e.g. 7.5h/day), so trim the
  // trailing .0 instead of always showing an integer.
  const fmtHours = (hours: number) => (Number.isInteger(hours) ? String(hours) : hours.toFixed(1));
  const capacityPeople =
    capacity.memberCount === 1 ? "1 person" : `${capacity.memberCount} people`;
  const allOpenSorted = [...openTasks].sort(sortByDueThenPriority);
  const upNext = showAllTasks ? allOpenSorted : allOpenSorted.slice(0, UPNEXT_PREVIEW);
  const events = showAllActivity ? activity : activity.slice(0, ACTIVITY_PREVIEW);

  return (
    // E30.5: the main frame is left-flush (no padding, no max-w cap) like the
    // Tasks workbench - the root owns the spacing, matching the Tasks list
    // column's px-4 so every view's content starts at the same x.
    // E34: pt-3.5 (not py-6/lg:py-10) so the first card row's top aligns with
    // the list views' toolbar buttons (both 14px below the topbar); the
    // mobile-only h1 sits above the card spacing, not inside it.
    <div className="px-4 pb-6 pt-3.5 lg:pb-10">
      <div className="mb-4 md:hidden">
        <h1 className="text-2xl font-semibold tracking-tight text-tx1">Dashboard</h1>
      </div>
      <div className="space-y-6">

      {/* E33.6: the landing row - colored metrics (tone = tinted icon chip +
          tone-colored value). Completed and the Recent-activity card are
          gone, replaced by the 7-day Velocity + Unused-capacity signals. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          label="Projects"
          value={String(projects.length)}
          sub={`${activeProjectCount} active`}
          icon={<FolderIcon className="h-4 w-4" />}
          tone="info"
        />
        <SummaryCard
          label="Open tasks"
          value={String(openTasks.length)}
          sub={
            overdueCount > 0
              ? `${overdueCount} overdue · ${dueSoonCount} due within 7 days`
              : `${dueSoonCount} due within 7 days`
          }
          icon={<ListTodoIcon className="h-4 w-4" />}
          tone="accent"
        />
        <SummaryCard
          label="Velocity"
          value={String(velocity.completed)}
          sub={`${velocity.perDay.toFixed(1)}/day · last ${CAPACITY_WINDOW_DAYS} days`}
          icon={<ZapIcon className="h-4 w-4" />}
          tone="success"
        />
        <SummaryCard
          label="Unused capacity"
          value={`${fmtHours(capacity.unusedHours)}h`}
          sub={`${capacity.unusedPct}% of ${fmtHours(capacity.availableHours)}h · ${capacityPeople} · last ${CAPACITY_WINDOW_DAYS} days`}
          icon={<ClockIcon className="h-4 w-4" />}
          tone="danger"
        />
      </div>

      {/* E33.1: the throughput graph lives on the landing page - between the
          two card rows, resized to fit; every series/marker/forecast/legend
          element of the old Graph view is kept. */}
      <DashboardGraph tasks={tasks} projects={allProjects} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section
          aria-labelledby="up-next-title"
          className="rounded-lg border border-hairline bg-surface/60 p-5"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 id="up-next-title" className="text-[13px] font-semibold text-tx1">
              Up next
            </h2>
            <button type="button" className={`${buttonGhost} -my-1`} onClick={onOpenBoard}>
              <KanbanIcon className="h-3.5 w-3.5" />
              Open Kanban
              <ChevronRightIcon className="h-3.5 w-3.5" />
            </button>
          </div>
          {upNext.length === 0 ? (
            <EmptyState
              className="mt-4"
              compact
              icon={<CircleCheckIcon className="h-4 w-4" />}
              text="Nothing open — enjoy the calm."
              action={
                <button type="button" className={buttonGhost} onClick={onNewTask}>
                  <ListTodoIcon className="h-3.5 w-3.5" />
                  New task
                </button>
              }
            />
          ) : (
            <>
              <ul
                className={`mt-3 divide-y divide-hairline ${
                  showAllTasks ? "max-h-80 overflow-y-auto pr-1" : ""
                }`}
              >
                {upNext.map((task) => {
                  const due = dueInfo(task);
                  return (
                    <li key={task.id}>
                      <button
                        type="button"
                        onClick={() => onOpenTask(task)}
                        aria-label={`Open task ${task.title}`}
                        className="group flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-surface-hover focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
                      >
                        <StatusIcon status={task.status} className="h-3.5 w-3.5" />
                        <span className="shrink-0 text-[12px] tabular-nums text-tx3">
                          {taskDisplayKey(task.id)}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-tx1">
                          {task.title}
                        </span>
                        <span className={`shrink-0 text-[12px] ${DUE_TONE_CLASS[due.tone]}`}>
                          {due.text}
                        </span>
                        <PriorityIcon priority={task.priority} className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
              {allOpenSorted.length > UPNEXT_PREVIEW ? (
                <button
                  type="button"
                  className={`${buttonGhost} mt-3`}
                  onClick={() => setShowAllTasks((value) => !value)}
                  aria-expanded={showAllTasks}
                >
                  {showAllTasks ? "Show fewer" : `View all ${allOpenSorted.length} open tasks`}
                </button>
              ) : null}
            </>
          )}
        </section>

        <section
          aria-labelledby="recent-activity-title"
          className="rounded-lg border border-hairline bg-surface/60 p-5"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 id="recent-activity-title" className="text-[13px] font-semibold text-tx1">
              Recent activity
            </h2>
            {activity.length > ACTIVITY_PREVIEW ? (
              <button
                type="button"
                className={`${buttonGhost} -my-1`}
                onClick={() => setShowAllActivity((value) => !value)}
                aria-expanded={showAllActivity}
              >
                {showAllActivity ? "Show fewer" : "View all"}
                <ChevronRightIcon
                  className={`h-3.5 w-3.5 transition-transform ${
                    showAllActivity ? "-rotate-90" : ""
                  }`}
                />
              </button>
            ) : null}
          </div>
          {events.length === 0 ? (
            <EmptyState
              className="mt-4"
              compact
              icon={<ActivityIcon className="h-4 w-4" />}
              text="Changes you make to tasks will appear here."
            />
          ) : (
            <ul
              className={`mt-3 space-y-3 ${
                showAllActivity ? "max-h-80 overflow-y-auto pr-1" : ""
              }`}
            >
              {events.map((event) => (
                <li key={event.id} className="flex items-start gap-2.5">
                  <ActivityDot type={event.type} />
                  <div className="min-w-0">
                    <p className="text-[13px] leading-[18px] text-tx1">{event.message}</p>
                    <p className="mt-0.5 font-mono text-[12px] text-tx3">
                      {relativeTime(event.timestamp)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      </div>
    </div>
  );
}