"use client";

import { useMemo, useState } from "react";
import { formatDay, formatTimestamp } from "@/lib/dates";
import { buttonGhost, buttonPrimary, buttonSecondary, iconButton } from "@/lib/styles";
import { useCapabilities } from "@/lib/use-capabilities";
import {
  PROJECT_STATUSES,
  projectStatusLabel,
  type ActivityEvent,
  type CommentReaction,
  type Label,
  type Member,
  type Project,
  type ProjectStatus,
  type Story,
  type Task,
  type TaskComment,
} from "@/lib/types";
import { entityTint } from "./avatar";
import { EmptyState } from "./empty-state";
import {
  ListHeaderRow,
  PaneAction,
  PaneDescription,
  PaneTaskList,
  PaneToggleButton,
  PropertyCards,
  ROW_ACTION_REVEAL,
  ROW_ACTION_SLOT,
  rowShellClass,
  toggleValue,
} from "./list-pane";
import {
  FilterIcon,
  FolderIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SlidersIcon,
  TrashIcon,
  XIcon,
} from "./icons";
import { Menu, type MenuOption } from "./menu";
import { SplitPane } from "./split-pane";
import {
  TaskContextPane,
  useTaskSlideOverEsc,
  type TaskPanelHandlers,
} from "./task-context-pane";
import { TaskPanel } from "./task-panel";

// E5.2: status hues (row dot + progress bar) - the old badge maps' semantics.
const PROGRESS_BAR_CLASS: Record<ProjectStatus, string> = {
  active: "bg-accent",
  planning: "bg-info",
  on_hold: "bg-warning",
  completed: "bg-status-done",
};
const PROJECT_STATUS_DOT: Record<ProjectStatus, string> = {
  active: "bg-status-done",
  planning: "bg-info",
  on_hold: "bg-status-paused",
  completed: "bg-tx3",
};

interface ProjectsViewProps {
  projects: Project[];
  tasks: Task[];
  members: Member[];
  /** Workspace stories (TaskPanel's story resolution). */
  stories: Story[];
  /** Workspace labels (E12.2) for the pane's task-row chips. */
  labels: Label[];
  /** Activity feed (project-scoped) for the task pane's activity section. */
  activities: ActivityEvent[];
  /** Workspace comments + reactions (sliced for the selected task). */
  comments: TaskComment[];
  reactions: CommentReaction[];
  /** The shared task pane's mutation/navigation handlers (E27.3). */
  panelHandlers: TaskPanelHandlers;
  /** View search (E9.1): filters projects by name. */
  search?: string;
  /** Search click-through (E9.3): the row to select on mount. */
  initialSelectedProjectId?: string;
  /** Opens the shared entity definition page (E18.1); null = create. */
  onOpenProjectEditor: (project: Project | null) => void;
  onDeleteProject: (project: Project) => void;
  onNewTaskForProject: (projectId: string) => void;
}

/**
 * E27.3: Projects as a split-pane workbench (accepted mockup
 * mockups/mockup-projects-split.html). The middle column is a SplitPane:
 * the top pane holds the list (toolbar, header row, hairline rows) and the
 * bottom pane the selected project's details. The right 420px column is the
 * shared task pane - the same TaskContextPane + TaskPanel as the Tasks
 * view - visible only while a task is selected in the bottom pane.
 */
export function ProjectsView({
  projects,
  tasks,
  members,
  stories,
  labels,
  activities,
  comments,
  reactions,
  panelHandlers,
  search = "",
  initialSelectedProjectId,
  onOpenProjectEditor,
  onDeleteProject,
  onNewTaskForProject,
}: ProjectsViewProps) {
  // E39.7 §6: the entity-write row of the role matrix. The server enforces
  // (backend/authz.py `require_manager`); this only decides what RENDERS, so
  // a Developer never sees a control that would answer 403.
  const caps = useCapabilities();
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedProjectId ?? null,
  );
  const [paneOpen, setPaneOpen] = useState(true);
  const [statusFilter, setStatusFilter] = useState<ProjectStatus[]>([]);
  const [ordering, setOrdering] = useState<"name" | "updated">("name");
  const [cols, setCols] = useState({ status: true, progress: true, tasks: true, updated: false });

  const memberNameById = useMemo(
    () => new Map(members.map((member) => [member.id, member.name])),
    [members],
  );
  const labelById = useMemo(() => new Map(labels.map((label) => [label.id, label])), [labels]);
  const projectTasksById = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      const list = map.get(task.projectId) ?? [];
      list.push(task);
      map.set(task.projectId, list);
    }
    return map;
  }, [tasks]);

  // View search (E9.1): projects whose name matches the topbar query.
  const searchQuery = search.trim().toLowerCase();
  const searched =
    searchQuery === ""
      ? projects
      : projects.filter((project) => project.name.toLowerCase().includes(searchQuery));

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: searched.length };
    for (const status of PROJECT_STATUSES) {
      counts[status] = searched.filter((project) => project.status === status).length;
    }
    return counts;
  }, [searched]);

  const visible = useMemo(() => {
    const filtered =
      statusFilter.length === 0
        ? searched
        : searched.filter((project) => statusFilter.includes(project.status));
    const sorted = [...filtered];
    if (ordering === "name") {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return sorted;
  }, [searched, statusFilter, ordering]);

  const selected = selectedId ? (projects.find((project) => project.id === selectedId) ?? null) : null;

  // E27.3: task selection for the shared right task pane. The task's home is
  // the bottom pane, so selecting a different project row clears it.
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const selectedTask = selectedTaskId
    ? (tasks.find((task) => task.id === selectedTaskId) ?? null)
    : null;
  const selectedComments = useMemo(
    () => (selectedTask ? comments.filter((comment) => comment.taskId === selectedTask.id) : []),
    [comments, selectedTask],
  );
  const selectedReactions = useMemo(() => {
    const ids = new Set(selectedComments.map((comment) => comment.id));
    return reactions.filter((reaction) => ids.has(reaction.commentId));
  }, [reactions, selectedComments]);
  // Esc closes the <1100px task slide-over (the workbench cascade doesn't
  // run here - same dialog/menu guard as the Tasks view's).
  useTaskSlideOverEsc(selectedTask !== null, () => setSelectedTaskId(null));

  const selectEntity = (id: string) => {
    setSelectedId(id);
    setSelectedTaskId(null);
  };

  const filterOptions: MenuOption[] = [
    {
      group: "Status",
      label: "All statuses",
      checked: statusFilter.length === 0,
      keepOpen: true,
      onSelect: () => setStatusFilter([]),
      detail: statusCounts.all,
    },
    ...PROJECT_STATUSES.map(
      (status): MenuOption => ({
        group: "Status",
        label: projectStatusLabel(status),
        icon: <span className={`h-2 w-2 rounded-full ${PROJECT_STATUS_DOT[status]}`} />,
        checked: statusFilter.includes(status),
        keepOpen: true,
        onSelect: () => setStatusFilter((current) => toggleValue(current, status)),
        detail: statusCounts[status],
      }),
    ),
  ];

  const displayOptions: MenuOption[] = [
    { group: "Display properties", label: "Status", checked: cols.status, keepOpen: true,
      onSelect: () => setCols((current) => ({ ...current, status: !current.status })) },
    { group: "Display properties", label: "Progress", checked: cols.progress, keepOpen: true,
      onSelect: () => setCols((current) => ({ ...current, progress: !current.progress })) },
    { group: "Display properties", label: "Tasks", checked: cols.tasks, keepOpen: true,
      onSelect: () => setCols((current) => ({ ...current, tasks: !current.tasks })) },
    { group: "Display properties", label: "Updated", checked: cols.updated, keepOpen: true,
      onSelect: () => setCols((current) => ({ ...current, updated: !current.updated })) },
    { group: "Ordering", label: "Name", checked: ordering === "name",
      onSelect: () => setOrdering("name") },
    { group: "Ordering", label: "Recently updated", checked: ordering === "updated",
      onSelect: () => setOrdering("updated") },
  ];

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1">
        <SplitPane
          top={
            <div className="px-4 pb-4 pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3 md:hidden">
            <h1 className="text-2xl font-semibold tracking-tight text-tx1">Projects</h1>
          </div>

          {projects.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 md:mt-0">
              <Menu
                buttonLabel="Filter"
                buttonClassName={`${buttonSecondary} py-1 text-[11px]`}
                panelClassName="w-56"
                options={filterOptions}
                button={
                  <>
                    <FilterIcon className="h-3.5 w-3.5" />
                    Filter
                    {statusFilter.length > 0 ? (
                      <span className="tabular rounded bg-accent px-1.5 font-mono text-[10px] font-medium leading-4 text-accent-ink">
                        {statusFilter.length}
                      </span>
                    ) : null}
                  </>
                }
              />
              <Menu
                buttonLabel="Display"
                buttonClassName={`${buttonSecondary} py-1 text-[11px]`}
                panelClassName="w-60"
                options={displayOptions}
                button={
                  <>
                    <SlidersIcon className="h-3.5 w-3.5" />
                    Display
                  </>
                }
              />
              <PaneToggleButton
                open={paneOpen}
                onToggle={() => setPaneOpen((current) => !current)}
                label="Toggle task context panel"
              />
              {statusFilter.map((status) => (
                <span
                  key={status}
                  className="inline-flex items-center gap-1 rounded border border-hairline bg-surface py-0.5 pl-2.5 pr-1 text-[11px] text-tx2"
                >
                  {projectStatusLabel(status)}
                  <button
                    type="button"
                    aria-label={`Clear status filter: ${projectStatusLabel(status)}`}
                    title={`Clear status filter: ${projectStatusLabel(status)}`}
                    className="flex h-4 w-4 items-center justify-center rounded text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    onClick={() =>
                      setStatusFilter((current) => current.filter((value) => value !== status))
                    }
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {statusFilter.length > 0 ? (
                <button type="button" className={buttonGhost} onClick={() => setStatusFilter([])}>
                  Clear filters
                </button>
              ) : null}
              <p className="tabular ml-auto text-[11px] text-tx3" aria-live="polite">
                Showing {visible.length} of {projects.length}
              </p>
              {caps.writeEntities ? (
                <button
                  type="button"
                  className={buttonPrimary}
                  onClick={() => onOpenProjectEditor(null)}
                >
                  <PlusIcon className="h-4 w-4" />
                  New project
                </button>
              ) : null}
            </div>
          ) : null}

          {projects.length === 0 ? (
            <EmptyState
              className="mt-8"
              icon={<FolderIcon className="h-5 w-5" />}
              text="No projects yet"
              action={
                caps.writeEntities ? (
                  <button
                    type="button"
                    className={buttonPrimary}
                    onClick={() => onOpenProjectEditor(null)}
                  >
                    <PlusIcon className="h-4 w-4" />
                    New project
                  </button>
                ) : undefined
              }
            />
          ) : visible.length === 0 ? (
            <EmptyState
              className="mt-8"
              icon={<SearchIcon className="h-5 w-5" />}
              text={`No projects match “${search.trim()}”.`}
              action={
                <button type="button" className={buttonSecondary} onClick={() => setStatusFilter([])}>
                  Clear filters
                </button>
              }
            />
          ) : (
            <div className="mt-2.5">
              <ListHeaderRow
                trailingClassName={caps.writeEntities ? "w-[50px]" : null}
              >
                <span className="w-6 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">Project</span>
                {cols.status && (
                  <span className="hidden w-28 shrink-0 text-right md:block">Status</span>
                )}
                {cols.progress && (
                  <span className="hidden w-24 shrink-0 text-right md:block">Progress</span>
                )}
                {cols.tasks && (
                  <span className="hidden w-16 shrink-0 text-right md:block">Tasks</span>
                )}
                {cols.updated && (
                  <span className="hidden w-16 shrink-0 text-right md:block">Updated</span>
                )}
              </ListHeaderRow>
              <ul role="list" aria-label="Projects" className="divide-y divide-hairline">
                {visible.map((project) => {
                  const projectTasks = projectTasksById.get(project.id) ?? [];
                  const isSelected = selectedId === project.id;
                  return (
                    <li
                      key={project.id}
                      tabIndex={0}
                      data-project-id={project.id}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => selectEntity(project.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && event.target === event.currentTarget) {
                          event.preventDefault();
                          selectEntity(project.id);
                        }
                      }}
                      className={rowShellClass(isSelected)}
                    >
                      {/* E26(a): single-line row on the TaskRow spec -
                          min-h-11 (44px), 12px/500/18px title, 11px secondary
                          cells, description lives in the context pane. */}
                      <div className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 pl-2 pr-2">
                        <span
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${entityTint(project.name)}`}
                          aria-hidden="true"
                        >
                          <FolderIcon className="h-3.5 w-3.5" />
                        </span>
                        <h3 className="min-w-0 flex-1 truncate text-[12px] font-medium leading-[18px] text-tx1">
                          {project.name}
                        </h3>
                        {cols.status && (
                          <span
                            className="hidden w-28 shrink-0 items-center justify-end gap-1.5 md:flex"
                            title={`Status: ${projectStatusLabel(project.status)}`}
                          >
                            <span
                              className={`h-2 w-2 rounded-full ${PROJECT_STATUS_DOT[project.status]}`}
                              aria-hidden="true"
                            />
                            <span className="text-[11px] text-tx2">
                              {projectStatusLabel(project.status)}
                            </span>
                          </span>
                        )}
                        {cols.progress && (
                          <div
                            className="hidden w-24 shrink-0 items-center justify-end gap-2 md:flex"
                            title={`Progress: ${project.progress}%`}
                          >
                            <span className="text-[11px] tabular-nums text-tx1">
                              {project.progress}%
                            </span>
                            <div
                              className="h-1 w-6 overflow-hidden rounded-full bg-hairline"
                              role="progressbar"
                              aria-valuenow={project.progress}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-label={`${project.name} progress`}
                            >
                              <div
                                className={`h-full rounded-full ${PROGRESS_BAR_CLASS[project.status]}`}
                                style={{ width: `${project.progress}%` }}
                              />
                            </div>
                          </div>
                        )}
                        {cols.tasks && (
                          <span
                            className="hidden w-16 shrink-0 text-right text-[11px] tabular-nums text-tx3 md:block"
                            title={`${projectTasks.length} tasks`}
                          >
                            {projectTasks.length} {projectTasks.length === 1 ? "task" : "tasks"}
                          </span>
                        )}
                        {cols.updated && (
                          <span
                            className="hidden w-16 shrink-0 text-right text-[11px] tabular-nums text-tx3 md:block"
                            title={`Updated ${formatTimestamp(project.updatedAt)}`}
                          >
                            {formatDay(project.updatedAt)}
                          </span>
                        )}
                        {/* E39.7 §6: entity writes are Manager-only - a
                            Developer's row carries no actions at all (the
                            wrapper is not rendered, not merely hidden), and the
                            header drops its reserve to match (`trailingClassName`
                            below) so the columns stay aligned either way.

                            E39.7 alignment fix: for a Manager the cluster is the
                            shared fixed 50px right-aligned gutter - the same
                            reservation ListHeaderRow makes - instead of a
                            content-sized div (which was 52px at gap-1 against a
                            50px header slot). */}
                        {caps.writeEntities ? (
                          <span
                            className={`${ROW_ACTION_SLOT} ${ROW_ACTION_REVEAL}`}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <button
                              type="button"
                              className={iconButton}
                              title="Edit project"
                              aria-label={`Edit project ${project.name}`}
                              onClick={() => onOpenProjectEditor(project)}
                            >
                              <PencilIcon className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              className={iconButton}
                              title="Delete project"
                              aria-label={`Delete project ${project.name}`}
                              onClick={() => onDeleteProject(project)}
                            >
                              <TrashIcon className="h-3.5 w-3.5" />
                            </button>
                          </span>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
            </div>
          }
          bottom={
            <div className="px-4 pb-6 pt-3">
              {selected ? (
                <>
                  {/* E34: mockup .ent-head - 16px display-font name + status
                      inline with a status dot. */}
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${entityTint(selected.name)}`}
                      aria-hidden="true"
                    >
                      <FolderIcon className="h-3.5 w-3.5" />
                    </span>
                    <h2 className="min-w-0 truncate font-display text-[16px] font-semibold tracking-tight text-tx1">
                      {selected.name}
                    </h2>
                    <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-tx2">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${PROJECT_STATUS_DOT[selected.status]}`}
                        aria-hidden="true"
                      />
                      {projectStatusLabel(selected.status)}
                    </span>
                  </div>
                  {/* E34: Properties as one row of compact cards (mockup .ent-meta). */}
                  <div className="mt-3">
                    <PropertyCards
                      items={[
                        {
                          label: "Progress",
                          value: (
                            <span className="inline-flex items-center gap-2">
                              <span className="tabular-nums">{selected.progress}%</span>
                              <span className="h-1 w-10 overflow-hidden rounded-full bg-hairline">
                                <span
                                  className={`block h-full rounded-full ${PROGRESS_BAR_CLASS[selected.status]}`}
                                  style={{ width: `${selected.progress}%` }}
                                />
                              </span>
                            </span>
                          ),
                        },
                        {
                          label: "Created",
                          value: formatDay(selected.createdAt),
                          title: formatTimestamp(selected.createdAt),
                        },
                        {
                          label: "Updated",
                          value: formatDay(selected.updatedAt),
                          title: formatTimestamp(selected.updatedAt),
                        },
                      ]}
                    />
                  </div>
                  {selected.description ? <PaneDescription text={selected.description} /> : null}
                  <PaneAction onClick={() => onNewTaskForProject(selected.id)}>
                    New task in this project
                  </PaneAction>
                  <PaneTaskList
                    tasks={projectTasksById.get(selected.id) ?? []}
                    allTasks={tasks}
                    memberNameById={memberNameById}
                    labelById={labelById}
                    emptyText="No tasks are linked to this project yet."
                    selectedTaskId={selectedTaskId ?? undefined}
                    onSelectTask={(task) => setSelectedTaskId(task.id)}
                  />
                </>
              ) : (
                <p className="pt-10 text-center text-[11px] leading-[18px] text-tx3">
                  Select a project to see its details.
                </p>
              )}
            </div>
          }
        />
      </div>
      {/*
        E27.3: the shared right task pane - the same TaskContextPane +
        TaskPanel as the Tasks view. Visible only while a task is selected
        (default A, accepted mockup) and the Panel toggle is on; <1100px it
        is the same fixed slide-over (Esc closes it via the hook above).
      */}
      <TaskContextPane open={paneOpen && selectedTask !== null} selected={selectedTask !== null}>
        {selectedTask && (
          <TaskPanel
            task={selectedTask}
            tasks={tasks}
            projects={projects}
            stories={stories}
            members={members}
            activities={activities}
            labels={labels}
            comments={selectedComments}
            reactions={selectedReactions}
            onPostComment={panelHandlers.onPostComment}
            onToggleReaction={panelHandlers.onToggleReaction}
            onDeleteComment={panelHandlers.onDeleteComment}
            onTaskLabelChange={panelHandlers.onTaskLabelChange}
            onCreateLabel={panelHandlers.onCreateLabel}
            onDeleteLabel={panelHandlers.onDeleteLabel}
            onOpenTask={(next) => setSelectedTaskId(next.id)}
            onClose={() => setSelectedTaskId(null)}
            onEdit={panelHandlers.onEdit}
            onDelete={panelHandlers.onDelete}
          />
        )}
      </TaskContextPane>
    </div>
  );
}
