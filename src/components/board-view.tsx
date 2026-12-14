"use client";

import { useMemo, useState } from "react";
import { formatDueDate } from "@/lib/dates";
import { taskDisplayKey } from "@/lib/ids";
import { DUE_TONE_CLASS, boardColumnOrder, dueInfo, taskMatchesQuery } from "@/lib/tasks";
import { iconButton, selectClass } from "@/lib/styles";
import { useCapabilities } from "@/lib/use-capabilities";
import type {
  ActivityEvent,
  CommentReaction,
  Label,
  Member,
  Project,
  Story,
  Task,
  TaskComment,
  TaskStatus,
} from "@/lib/types";
import { Avatar } from "./avatar";
import { EmptyState } from "./empty-state";
import { Tooltip } from "./tooltip";
import { PriorityIcon, PRIORITY_META } from "./priority-icon";
import { TaskPanelSlideOver } from "./task-panel-slide-over";
import { type TaskPanelHandlers } from "./task-context-pane";
import { CalendarIcon, InboxIcon, LinkIcon, PlusIcon, SubTasksIcon } from "./icons";
import { PlanningFrame } from "./planning-frame";

interface Column {
  status: TaskStatus;
  label: string;
  dot: string;
}

const COLUMNS: Column[] = [
  { status: "todo", label: "Todo", dot: "bg-status-todo" },
  { status: "in_progress", label: "In Progress", dot: "bg-status-in-progress" },
  { status: "paused", label: "Paused", dot: "bg-status-paused" },
  { status: "done", label: "Done", dot: "bg-status-done" },
];

interface BoardViewProps {
  tasks: Task[];
  members: Member[];
  /** View search (E9.1): filters cards by title or namespace key. */
  search?: string;
  /**
   * Move a task to a status (drag-and-drop). The caller provides the same
   * semantics the edit modal has: persist, refresh, standard activity event,
   * and a no-op when the status is unchanged.
   */
  onMoveTask: (taskId: string, status: TaskStatus) => void;
  /** Open the definition page in create mode with the column's status prefilled. */
  onNewTask: (status: TaskStatus) => void;
  /**
   * Full context panel wiring (E4.1): a card click opens TaskPanel - the
   * workbench component - as a fixed right slide-over. One shared
   * TaskPanelHandlers object (E29.1: the same the entity views receive).
   */
  projects: Project[];
  stories: Story[];
  activities: ActivityEvent[];
  labels: Label[];
  comments: TaskComment[];
  reactions: CommentReaction[];
  panelHandlers: TaskPanelHandlers;
}

/** True while the task has at least one prerequisite that is not Done. */
function taskBlocked(task: Task, tasks: Task[]): boolean {
  if (task.status === "done" || task.dependsOn.length === 0) return false;
  return task.dependsOn.some(
    (depId) => tasks.find((item) => item.id === depId)?.status !== "done",
  );
}

/**
 * Kanban board (E4.1, modern-app style): one flat column per status. Cards are
 * minimal - key, title, priority icon, due chip, sub-task count, blocked
 * marker, assignee avatar (the status icon is the column's job). Cards drag
 * between columns (native HTML5 drag-and-drop, same onMoveTask path as
 * before) and click open the full task context panel (TaskPanel) as a fixed
 * right slide-over - the workbench component, so board and list share one
 * detail experience (direction B).
 */
export function BoardView({
  tasks,
  members,
  search = "",
  onMoveTask,
  onNewTask,
  projects,
  stories,
  activities,
  labels,
  comments,
  reactions,
  panelHandlers,
}: BoardViewProps) {
  // E39.7 §6: the Kanban drag row of the matrix - a Developer drags only
  // their own cards (an Unassigned card is Manager-only: nobody "is" its
  // assignee). Other cards keep click-to-open-panel. The server enforces the
  // same rule on PATCH /tasks/{id}; this decides what is draggable.
  const caps = useCapabilities();
  const memberNameById = useMemo(
    () => new Map(members.map((member) => [member.id, member.name])),
    [members],
  );
  // View search (E9.1): cards by title/key. Blocked-state derivation below
  // still reads the FULL task list - a prerequisite hidden by the search is
  // still a prerequisite.
  const visibleTasks = useMemo(
    () => tasks.filter((task) => taskMatchesQuery(task, search)),
    [tasks, search],
  );
  // E33.4: project filter - the same control as the Graph view's (E30.4),
  // stacked on top of the view search and the sidebar project context: it
  // narrows the in-scope set in place and resets to "All projects".
  const [projectId, setProjectId] = useState<string | null>(null);
  const filteredTasks = useMemo(
    () => visibleTasks.filter((task) => !projectId || task.projectId === projectId),
    [visibleTasks, projectId],
  );
  // Sub-task progress per parent (E13.2): a quiet n/m chip on the parent
  // card; sub-tasks are themselves cards in their own status columns.
  const subTaskStats = useMemo(() => {
    const stats = new Map<string, { done: number; total: number }>();
    for (const task of tasks) {
      if (!task.parentId) continue;
      const current = stats.get(task.parentId) ?? { done: 0, total: 0 };
      current.total += 1;
      if (task.status === "done") current.done += 1;
      stats.set(task.parentId, current);
    }
    return stats;
  }, [tasks]);
  // Drag state: which card is being dragged and which column is hovered.
  // Both reset on drag end / drop, including drops outside any column.
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<TaskStatus | null>(null);
  // E4.1: the card whose context panel is open (fixed right slide-over).
  // Esc closes it inside TaskPanelSlideOver (E29.1 - the shared component
  // owns the guarded capture handler for every Planning view).
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Resolved against the live snapshot each render - a task deleted (or
  // moved out of scope) while the panel is open closes it automatically.
  const selectedTask = selectedId
    ? tasks.find((task) => task.id === selectedId)
    : undefined;

  // E33.4: the board's PlanningFrame toolbar - the graph's exact project
  // filter control (same markup shape: native select + task count span).
  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor="board-project-filter" className="sr-only">
        Filter by project
      </label>
      <select
        id="board-project-filter"
        className={`${selectClass} w-64 max-w-full`}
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
        {filteredTasks.length} task{filteredTasks.length === 1 ? "" : "s"}
      </span>
    </div>
  );

  return (
    // E30.2: the board renders inside the shared PlanningFrame (E30.1) - the
    // header block (back button + mobile h1) and the mt-6 whitespace are
    // gone, and the frame owns the height (the old xl viewport calc is
    // dropped). The frame's toolbar row keeps the board's outer container
    // on the shared Planning top-left alignment point. The columns keep
    // their 230px minimum (the compact card design holds four readable at
    // 1280px); the overflow-x-auto wrapper is a safety net for narrow
    // widths, and on xl each column scrolls its card list internally - the
    // Modern board model, not a page that stretches with its content.
    <>
      <PlanningFrame toolbar={toolbar}>
        <div className="h-full overflow-x-auto">
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:h-full xl:grid-cols-[repeat(4,minmax(230px,1fr))]">
        {COLUMNS.map((column) => {
          const cards = boardColumnOrder(
            filteredTasks.filter((task) => task.status === column.status),
            column.status,
          );
          return (
            <section
              key={column.status}
              aria-label={`${column.label} column`}
              className={`flex flex-col rounded-lg p-2 transition-colors ${
                draggingId !== null && dragOver === column.status
                  ? "bg-accent-soft/60 ring-2 ring-accent/30"
                  : "bg-surface-sunken"
              }`}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDragOver(column.status);
              }}
              onDragLeave={(event) => {
                // Ignore leaves that are just moving across child elements.
                const next = event.relatedTarget as Node | null;
                if (next !== null && event.currentTarget.contains(next)) return;
                setDragOver(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const taskId = event.dataTransfer.getData("text/plain");
                setDragOver(null);
                setDraggingId(null);
                if (!taskId) return;
                // E39.7 §6: the mirror of the card's `draggable` gate - a drop
                // that names a task this session may not move is ignored (the
                // server would answer 403 anyway; the UI simply does not ask).
                const target = tasks.find((task) => task.id === taskId);
                if (target === undefined || !caps.editTask(target)) return;
                onMoveTask(taskId, column.status);
              }}
            >
              <div className="flex items-center gap-2 px-1.5 pb-3">
                <span className={`h-2 w-2 rounded-full ${column.dot}`} aria-hidden="true" />
                <h2 className="text-[13px] font-semibold text-tx1">{column.label}</h2>
                <span className="ml-auto rounded bg-surface-hover px-2 py-0.5 text-[11px] text-tx2">
                  {cards.length}
                </span>
                <button
                  type="button"
                  className={iconButton}
                  onClick={() => onNewTask(column.status)}
                  aria-label={`Add task to ${column.label}`}
                  title={`Add task to ${column.label}`}
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                </button>
              </div>
              {cards.length === 0 ? (
                <EmptyState
                  compact
                  className="xl:flex-1"
                  icon={<InboxIcon className="h-4 w-4" />}
                  text="No tasks here"
                />
              ) : (
                <ul className="space-y-2.5 xl:min-h-0 xl:flex-1 xl:overflow-y-auto">
                  {cards.map((task) => {
                    const due = dueInfo(task);
                    const blocked = taskBlocked(task, tasks);
                    // E39.7 §6: a Developer drags only their own cards. The
                    // cursor follows the same predicate, so a card that cannot
                    // be dragged does not advertise that it can.
                    const draggable = caps.editTask(task);
                    const member = task.assigneeId
                      ? memberNameById.get(task.assigneeId)
                      : undefined;
                    const dueClass =
                      task.status === "done" ? "text-tx3" : DUE_TONE_CLASS[due.tone];
                    return (
                      <li
                        key={task.id}
                        // The card's identity, pinned for the probes and the
                        // e2e board checks (the same convention TaskRow uses).
                        data-task-id={task.id}
                        draggable={draggable}
                        tabIndex={0}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setSelectedId(task.id);
                          }
                        }}
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", task.id);
                          setDraggingId(task.id);
                        }}
                        onDragEnd={() => {
                          setDraggingId(null);
                          setDragOver(null);
                        }}
                        onClick={() => setSelectedId(task.id)}
                        // E33.3: the card sits on --bb-board-card - a clear
                        // step above the sunken swimlane in the dark theme
                        // (#0d1030 lane -> #171e4a card -> #1b2250 hover);
                        // the light theme keeps the white card on the lane.
                        className={`rounded-md border border-hairline bg-board-card px-2.5 py-2 transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                          draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                        } ${draggingId === task.id ? "opacity-50" : ""}`}
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="shrink-0 text-[11px] tabular-nums text-tx3">
                            {taskDisplayKey(task.id)}
                          </span>
                          <p
                            className={`min-w-0 flex-1 truncate text-[13px] font-medium ${
                              task.status === "done" ? "text-tx3" : "text-tx1"
                            }`}
                          >
                            {task.title}
                          </p>
                        </div>
                        <div className="mt-1.5 flex items-center gap-2 text-[11px]">
                          <Tooltip
                            label={PRIORITY_META[task.priority].label}
                            ariaLabel={`Priority: ${PRIORITY_META[task.priority].label}`}
                          >
                            <PriorityIcon
                              priority={task.priority}
                              className="h-3.5 w-3.5 text-tx3"
                            />
                          </Tooltip>
                          <span className={`inline-flex items-center gap-1 ${dueClass}`}>
                            <CalendarIcon className="h-3.5 w-3.5" />
                            <span className="tabular-nums">
                              {formatDueDate(task.dueDate)}
                            </span>
                          </span>
                          {subTaskStats.get(task.id) ? (
                            <span
                              title={`${subTaskStats.get(task.id)!.done} of ${
                                subTaskStats.get(task.id)!.total
                              } sub-tasks done`}
                              className="inline-flex items-center gap-1 text-tx3"
                            >
                              <SubTasksIcon className="h-3.5 w-3.5" />
                              <span className="tabular-nums">
                                {subTaskStats.get(task.id)!.done}/{subTaskStats.get(task.id)!.total}
                              </span>
                            </span>
                          ) : null}
                          {blocked ? (
                            <Tooltip
                              label="Waiting on prerequisites"
                              ariaLabel="Waiting on prerequisites"
                            >
                              <LinkIcon className="h-3.5 w-3.5 text-warning" />
                            </Tooltip>
                          ) : null}
                          <div className="ml-auto shrink-0">
                            {member ? (
                              <Tooltip label={member} ariaLabel={`Assignee: ${member}`}>
                                <Avatar name={member} size="xs" />
                              </Tooltip>
                            ) : (
                              <span className="text-[10px] text-warning">Unassigned</span>
                            )}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
        </div>
        </div>
      </PlanningFrame>

      {/* E4.1/E29.1: card click opens the shared task slide-over - the full
          TaskPanel (editable properties, labels, sub-tasks, blocks, comments,
          activity, the menu's Edit/Delete) in a fixed right host. The Timeline
          and Dependencies views reuse this exact component. */}
      {selectedTask ? (
        <TaskPanelSlideOver
          task={selectedTask}
          tasks={tasks}
          projects={projects}
          stories={stories}
          members={members}
          activities={activities}
          labels={labels}
          comments={comments}
          reactions={reactions}
          panelHandlers={panelHandlers}
          onOpenTask={(task) => setSelectedId(task.id)}
          onClose={() => setSelectedId(null)}
        />
      ) : null}
    </>
  );
}