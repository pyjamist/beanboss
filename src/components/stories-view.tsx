"use client";

import { useMemo, useState } from "react";
import { displayKey } from "@/lib/ids";
import { formatDay, formatTimestamp } from "@/lib/dates";
import { buttonGhost, buttonPrimary, buttonSecondary, iconButton } from "@/lib/styles";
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
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SlidersIcon,
  TargetIcon,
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

interface StoriesViewProps {
  stories: Story[];
  /** Workspace projects: the Filter's Project group (a story matches when one
   *  of its tasks belongs to a selected project) and the pane's project row. */
  projects: Project[];
  /** Tasks linked to each story, keyed by story id. */
  taskCounts: Map<string, number>;
  tasks: Task[];
  members: Member[];
  /** Workspace labels (E12.2) for the pane's task-row chips. */
  labels: Label[];
  /** Activity feed (project-scoped) for the task pane's activity section. */
  activities: ActivityEvent[];
  /** Workspace comments + reactions (sliced for the selected task). */
  comments: TaskComment[];
  reactions: CommentReaction[];
  /** The shared task pane's mutation/navigation handlers (E27.3). */
  panelHandlers: TaskPanelHandlers;
  /** View search (E9.1): filters stories by name. */
  search?: string;
  /** Search click-through (E9.3): the row to select on mount. */
  initialSelectedStoryId?: string;
  /** Opens the shared entity definition page (E18.1); null = create. */
  onOpenStoryEditor: (story: Story | null) => void;
  onDeleteStory: (story: Story) => void;
  onNewTaskForStory: (storyId: string) => void;
}

/**
 * E27.3: Stories as a split-pane workbench (accepted mockup
 * mockups/mockup-projects-split.html) - same geometry as Projects: the
 * middle column is a SplitPane (list on top, the selected story's details
 * below) and the right 420px column is the shared task pane, visible only
 * while a task is selected in the bottom pane.
 */
export function StoriesView({
  stories,
  projects,
  taskCounts,
  tasks,
  members,
  labels,
  activities,
  comments,
  reactions,
  panelHandlers,
  search = "",
  initialSelectedStoryId,
  onOpenStoryEditor,
  onDeleteStory,
  onNewTaskForStory,
}: StoriesViewProps) {
  // E39.7 §6: entity writes are Manager-only (the server enforces; this only
  // decides what renders - a Developer never sees a control that 403s).
  const caps = useCapabilities();
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedStoryId ?? null);
  const [paneOpen, setPaneOpen] = useState(true);
  const [projectFilter, setProjectFilter] = useState<string[]>([]);
  const [ordering, setOrdering] = useState<"name" | "progress">("name");
  const [cols, setCols] = useState({ progress: true, tasks: true, updated: false });

  const memberNameById = useMemo(
    () => new Map(members.map((member) => [member.id, member.name])),
    [members],
  );
  const labelById = useMemo(() => new Map(labels.map((label) => [label.id, label])), [labels]);
  const storyTasksById = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.storyId) continue;
      const list = map.get(task.storyId) ?? [];
      list.push(task);
      map.set(task.storyId, list);
    }
    return map;
  }, [tasks]);

  // View search (E9.1): stories whose name matches the topbar query.
  const searchQuery = search.trim().toLowerCase();
  const searched =
    searchQuery === ""
      ? stories
      : stories.filter((story) => story.name.toLowerCase().includes(searchQuery));

  /** project -> the stories of its tasks (Filter's Project group). */
  const projectStoryIds = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const task of tasks) {
      if (!task.storyId) continue;
      const set = map.get(task.projectId) ?? new Set<string>();
      set.add(task.storyId);
      map.set(task.projectId, set);
    }
    return map;
  }, [tasks]);

  const projectCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const project of projects) {
      const storyIds = projectStoryIds.get(project.id) ?? new Set<string>();
      counts[project.id] = [...storyIds].filter((id) =>
        searched.some((story) => story.id === id),
      ).length;
    }
    return counts;
  }, [projects, projectStoryIds, searched]);

  const visible = useMemo(() => {
    const filtered =
      projectFilter.length === 0
        ? searched
        : searched.filter((story) =>
            projectFilter.some((projectId) =>
              (projectStoryIds.get(projectId) ?? new Set<string>()).has(story.id),
            ),
          );
    const sorted = [...filtered];
    if (ordering === "name") {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      sorted.sort((a, b) => b.progress - a.progress || a.name.localeCompare(b.name));
    }
    return sorted;
  }, [searched, projectFilter, ordering, projectStoryIds]);

  const selected = selectedId ? (stories.find((story) => story.id === selectedId) ?? null) : null;

  // E27.3: task selection for the shared right task pane. The task's home is
  // the bottom pane, so selecting a different story row clears it.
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
  // Esc closes the <1100px task slide-over (same dialog/menu guard).
  useTaskSlideOverEsc(selectedTask !== null, () => setSelectedTaskId(null));

  const selectEntity = (id: string) => {
    setSelectedId(id);
    setSelectedTaskId(null);
  };

  const filterOptions: MenuOption[] = [
    { group: "Project", label: "All projects", checked: projectFilter.length === 0,
      keepOpen: true, onSelect: () => setProjectFilter([]), detail: searched.length },
    ...projects.map(
      (project): MenuOption => ({
        group: "Project",
        label: project.name,
        checked: projectFilter.includes(project.id),
        keepOpen: true,
        onSelect: () => setProjectFilter((current) => toggleValue(current, project.id)),
        detail: projectCounts[project.id] ?? 0,
      }),
    ),
  ];

  const displayOptions: MenuOption[] = [
    { group: "Display properties", label: "Progress", checked: cols.progress, keepOpen: true,
      onSelect: () => setCols((current) => ({ ...current, progress: !current.progress })) },
    { group: "Display properties", label: "Tasks", checked: cols.tasks, keepOpen: true,
      onSelect: () => setCols((current) => ({ ...current, tasks: !current.tasks })) },
    { group: "Display properties", label: "Updated", checked: cols.updated, keepOpen: true,
      onSelect: () => setCols((current) => ({ ...current, updated: !current.updated })) },
    { group: "Ordering", label: "Name", checked: ordering === "name",
      onSelect: () => setOrdering("name") },
    { group: "Ordering", label: "Progress", checked: ordering === "progress",
      onSelect: () => setOrdering("progress") },
  ];

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1">
        <SplitPane
          top={
            <div className="px-4 pb-4 pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3 md:hidden">
            <h1 className="text-2xl font-semibold tracking-tight text-tx1">Stories</h1>
          </div>

          {stories.length > 0 ? (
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
                    {projectFilter.length > 0 ? (
                      <span className="tabular rounded bg-accent px-1.5 font-mono text-[10px] font-medium leading-4 text-accent-ink">
                        {projectFilter.length}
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
              {projectFilter.map((projectId) => {
                const name = projects.find((project) => project.id === projectId)?.name;
                if (!name) return null;
                return (
                  <span
                    key={projectId}
                    className="inline-flex items-center gap-1 rounded border border-hairline bg-surface py-0.5 pl-2.5 pr-1 text-[11px] text-tx2"
                  >
                    {name}
                    <button
                      type="button"
                      aria-label={`Clear project filter: ${name}`}
                      title={`Clear project filter: ${name}`}
                      className="flex h-4 w-4 items-center justify-center rounded text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      onClick={() =>
                        setProjectFilter((current) => current.filter((value) => value !== projectId))
                      }
                    >
                      <XIcon className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
              {projectFilter.length > 0 ? (
                <button type="button" className={buttonGhost} onClick={() => setProjectFilter([])}>
                  Clear filters
                </button>
              ) : null}
              <p className="tabular ml-auto text-[11px] text-tx3" aria-live="polite">
                Showing {visible.length} of {stories.length}
              </p>
              {caps.writeEntities ? (
                <button type="button" className={buttonPrimary} onClick={() => onOpenStoryEditor(null)}>
                  <PlusIcon className="h-4 w-4" />
                  New story
                </button>
              ) : null}
            </div>
          ) : null}

          {stories.length === 0 ? (
            <EmptyState
              className="mt-8"
              icon={<TargetIcon className="h-5 w-5" />}
              text="No stories yet"
              action={
                caps.writeEntities ? (
                  <button type="button" className={buttonPrimary} onClick={() => onOpenStoryEditor(null)}>
                    <PlusIcon className="h-4 w-4" />
                    New story
                  </button>
                ) : undefined
              }
            />
          ) : visible.length === 0 ? (
            <EmptyState
              className="mt-8"
              icon={<SearchIcon className="h-5 w-5" />}
              text={`No stories match “${search.trim()}”.`}
              action={
                <button type="button" className={buttonSecondary} onClick={() => setProjectFilter([])}>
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
                <span className="min-w-0 flex-1">Story</span>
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
              <ul role="list" aria-label="Stories" className="divide-y divide-hairline">
                {visible.map((story) => {
                  const count = taskCounts.get(story.id) ?? 0;
                  const isSelected = selectedId === story.id;
                  return (
                    <li
                      key={story.id}
                      tabIndex={0}
                      data-story-id={story.id}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => selectEntity(story.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && event.target === event.currentTarget) {
                          event.preventDefault();
                          selectEntity(story.id);
                        }
                      }}
                      className={rowShellClass(isSelected)}
                    >
                      {/* E26(a): single-line row on the TaskRow spec -
                          min-h-11 (44px), 12px/500/18px title, 11px secondary
                          cells, description lives in the context pane. */}
                      <div className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 pl-2 pr-2">
                        <span
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${entityTint(story.name)}`}
                          aria-hidden="true"
                        >
                          <TargetIcon className="h-3.5 w-3.5" />
                        </span>
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <h3 className="min-w-0 truncate text-[12px] font-medium leading-[18px] text-tx1">
                            {story.name}
                          </h3>
                          <span className="tabular shrink-0 text-[11px] text-tx3">
                            {displayKey(story.id, "ST")}
                          </span>
                        </div>
                        {cols.progress && (
                          <div
                            className="hidden w-24 shrink-0 items-center justify-end gap-2 md:flex"
                            title={`Progress: ${story.progress}%`}
                          >
                            <span className="text-[11px] tabular-nums text-tx1">{story.progress}%</span>
                            <div
                              className="h-1 w-6 overflow-hidden rounded-full bg-hairline"
                              role="progressbar"
                              aria-valuenow={story.progress}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-label={`${story.name} progress`}
                            >
                              <div
                                className="h-full rounded-full bg-accent"
                                style={{ width: `${story.progress}%` }}
                              />
                            </div>
                          </div>
                        )}
                        {cols.tasks && (
                          <span
                            className="hidden w-16 shrink-0 text-right text-[11px] tabular-nums text-tx3 md:block"
                            title={`${count} tasks`}
                          >
                            {count} {count === 1 ? "task" : "tasks"}
                          </span>
                        )}
                        {cols.updated && (
                          <span
                            className="hidden w-16 shrink-0 text-right text-[11px] tabular-nums text-tx3 md:block"
                            title={`Updated ${formatTimestamp(story.updatedAt)}`}
                          >
                            {formatDay(story.updatedAt)}
                          </span>
                        )}
                        {/* E39.7 §6: entity writes are Manager-only (the row and
                            the header's reserve drop together, so the columns
                            stay aligned). The cluster is the shared fixed 50px
                            right-aligned gutter - ListHeaderRow's reservation. */}
                        {caps.writeEntities ? (
                          <span
                            className={`${ROW_ACTION_SLOT} ${ROW_ACTION_REVEAL}`}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <button
                              type="button"
                              className={iconButton}
                              title="Edit story"
                              aria-label={`Edit story ${story.name}`}
                              onClick={() => onOpenStoryEditor(story)}
                            >
                              <PencilIcon className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              className={iconButton}
                              title="Delete story"
                              aria-label={`Delete story ${story.name}`}
                              onClick={() => onDeleteStory(story)}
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
                  {/* E34: mockup .ent-head - 16px display-font name + linked
                      count + ST- key inline. */}
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${entityTint(selected.name)}`}
                      aria-hidden="true"
                    >
                      <TargetIcon className="h-3.5 w-3.5" />
                    </span>
                    <h2 className="min-w-0 truncate font-display text-[16px] font-semibold tracking-tight text-tx1">
                      {selected.name}
                    </h2>
                    <span className="shrink-0 text-[11px] text-tx2">
                      {(taskCounts.get(selected.id) ?? 0)} linked{" "}
                      {(taskCounts.get(selected.id) ?? 0) === 1 ? "task" : "tasks"}
                    </span>
                    <span className="tabular shrink-0 text-[11px] text-tx3">
                      {displayKey(selected.id, "ST")}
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
                                  className="block h-full rounded-full bg-accent"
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
                  <PaneAction onClick={() => onNewTaskForStory(selected.id)}>
                    New task in this story
                  </PaneAction>
                  <PaneTaskList
                    tasks={storyTasksById.get(selected.id) ?? []}
                    allTasks={tasks}
                    memberNameById={memberNameById}
                    labelById={labelById}
                    emptyText="No tasks are grouped under this story yet."
                    selectedTaskId={selectedTaskId ?? undefined}
                    onSelectTask={(task) => setSelectedTaskId(task.id)}
                  />
                </>
              ) : (
                <p className="pt-10 text-center text-[11px] leading-[18px] text-tx3">
                  Select a story to see its details.
                </p>
              )}
            </div>
          }
        />
      </div>
      {/*
        E27.3: the shared right task pane - the same TaskContextPane +
        TaskPanel as the Tasks view. Visible only while a task is selected
        (default A) and the Panel toggle is on; <1100px it is the same fixed
        slide-over (Esc closes it via the hook above).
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
