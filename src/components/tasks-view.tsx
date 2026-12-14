"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { taskDisplayKey } from "@/lib/ids";
import { nextNavIndex, prevNavIndex } from "@/lib/list-nav";
import { buttonGhost, buttonPrimary, buttonSecondary } from "@/lib/styles";
import {
  DISPLAY_COLUMN_LABELS,
  DISPLAY_COLUMN_ORDER,
  GROUPING_KEYS,
  GROUPING_LABELS,
  ORDERING_KEYS,
  ORDERING_LABELS,
  nestSubTasks,
  type TaskRowEntry,
} from "@/lib/row-display";
import { blockingDependencyTitles, sortByDueThenPriority } from "@/lib/tasks";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  type ActivityEvent,
  type CommentReaction,
  type Label,
  type Member,
  type Project,
  type ReactionEmoji,
  type Story,
  type Task,
  type TaskComment,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/types";
import { useRowDisplay } from "@/lib/use-row-display";
import { useCapabilities } from "@/lib/use-capabilities";
import {
  FilterIcon,
  FolderIcon,
  InboxIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SlidersIcon,
  StatusInProgressIcon,
  TagIcon,
  TargetIcon,
  TeamIcon,
  TrashIcon,
  XIcon,
} from "./icons";
import { ContextMenu, type ContextMenuOption } from "./context-menu";
import { EmptyState } from "./empty-state";
import { ListHeaderRow, PaneToggleButton } from "./list-pane";
import { Menu, type MenuOption } from "./menu";
import { PriorityIcon, PRIORITY_META, PRIORITY_ORDER } from "./priority-icon";
import { StatusIcon, STATUS_META, STATUS_ORDER } from "./status-icon";
import { TaskContextPane } from "./task-context-pane";
import { TaskPanel } from "./task-panel";
import { TaskRow } from "./task-row";

/** Multi-select toggle for a filter-group value (E17.2). */
function toggleValue<T>(current: T[], value: T): T[] {
  return current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
}

interface TasksViewProps {
  tasks: Task[];
  projects: Project[];
  stories: Story[];
  members: Member[];
  /** Feed events (project-scoped) for the context panel's Activity section. */
  activities: ActivityEvent[];
  /**
   * Project pinned by the side-nav project context, when one is selected.
   * While pinned, the list is restricted to that project and the local
   * project filter is hidden.
   */
  pinnedProjectId: string | null;
  onNewTask: () => void;
  /** Display menu "Board" (E16.1): navigate to the Kanban view. */
  onOpenBoard: () => void;
  onEdit: (task: Task) => void;
  onDelete: (task: Task) => void;
  /** Row status quick-edit (E2.3); wired to the shared mutation path. */
  onStatusChange: (task: Task, status: TaskStatus) => void;
  /** Row priority quick-edit (E2.3). */
  onPriorityChange: (task: Task, priority: TaskPriority) => void;
  /**
   * View search (E9.1/E9.2): owned by the shell. The topbar input carries
   * the pinned id=filter-search (visible at md+); the toolbar keeps a
   * mobile-only input (id=filter-search-mobile) bound to the same state.
   */
  search: string;
  onSearchChange: (value: string) => void;
  /** Search click-through (E9.3): the task to select (context panel) on mount. */
  initialSelectedTaskId?: string;
  /** Workspace labels (wire v1.1): row chips + the Filter menu's Labels group. */
  labels: Label[];
  /** Immediate label-assignment change (row panel; the shared mutation path). */
  onTaskLabelChange: (taskId: string, labelIds: string[]) => void;
  /** Create-on-the-fly; resolves to the new label id (null on failure/dup). */
  onCreateLabel: (name: string, color: string) => Promise<string | null>;
  /** Delete a label entity (unlinks every task). */
  onDeleteLabel: (label: Label) => void;
  /** Discussion (E15.2): the workspace's comments + reactions (the view
   *  slices them for the selected task's context panel). */
  comments: TaskComment[];
  reactions: CommentReaction[];
  onPostComment: (taskId: string, body: string, authorId: string) => void;
  onToggleReaction: (commentId: string, authorId: string, emoji: ReactionEmoji) => void;
  onDeleteComment: (commentId: string) => void;
}

export function TasksView({
  tasks,
  projects,
  stories,
  members,
  activities,
  pinnedProjectId,
  onNewTask,
  onOpenBoard,
  onEdit,
  onDelete,
  onStatusChange,
  onPriorityChange,
  search,
  onSearchChange,
  initialSelectedTaskId,
  labels,
  onTaskLabelChange,
  onCreateLabel,
  onDeleteLabel,
  comments,
  reactions,
  onPostComment,
  onToggleReaction,
  onDeleteComment,
}: TasksViewProps) {
  // E39.7 §6: the task-edit / task-delete rows of the role matrix. Applied
  // per task at the two places a row exposes them - the hover actions and the
  // right-click menu - by withholding the handler, which TaskRow already reads
  // as "render this row read-only". The server stays the enforcer.
  const caps = useCapabilities();
  // Filter groups are multi-select (E17.2): each group holds an array of the
  // selected values; empty = no restriction for that group (all). OR within a
  // group, AND across groups. Picking values keeps the Filter menu open
  // (keepOpen), so several values can be toggled in one opening.
  const [statusFilter, setStatusFilter] = useState<TaskStatus[]>([]);
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority[]>([]);
  const [projectFilter, setProjectFilter] = useState<string[]>([]);
  const [storyFilter, setStoryFilter] = useState<string[]>([]);
  const [assigneeFilter, setMemberFilter] = useState<string[]>([]);
  const [labelFilter, setLabelFilter] = useState<string[]>([]);
  // E25: the toolbar's pane toggle - shows/hides the inline 420px context
  // column at >=1100px (below that the pane is a slide-over on selection).
  const [paneOpen, setPaneOpen] = useState(true);
  /** Explicitly toggled filter sections (E20.3): an explicit toggle wins
      over the derived default (a section opens while it has active values;
      when none do, Status - the first - opens). Persists across openings
      while the view is mounted. */
  const [sectionToggles, setSectionToggles] = useState<Record<string, boolean>>({});
  // Display settings (E16.1): columns, grouping, ordering, completed-issues,
  // sub-task nesting - persisted in localStorage, applied on mount.
  const {
    rowDisplay,
    setColumn,
    setGrouping,
    setOrdering,
    setShowCompleted,
    setShowSubTasks,
  } = useRowDisplay();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialSelectedTaskId ?? null);
  // Right-click context menu (E7.2): the row + pointer position of the open
  // menu; null = closed. Options are built at render time from the same
  // handlers the row's hover menus use (capability parity).
  const [ctxMenu, setCtxMenu] = useState<{ task: Task; x: number; y: number } | null>(null);
  // E7.2: announced to screen readers on every keyboard row move.
  const [navAnnouncement, setNavAnnouncement] = useState("");

  // Esc clears the selection (closes the slide-over below 1100px) unless an
  // overlay - dialog or menu - owns the Escape key first. Registered in the
  // CAPTURE phase on window: it runs before any dialog/menu handler for the
  // same keydown, so a [role=dialog]/[role=menu] present here is genuinely
  // open and owns this Escape (it closes itself; we must not also clear the
  // selection). A bubble-phase query is unreliable: React flushes discrete
  // updates synchronously, so a dialog closing itself is already gone from
  // the DOM by the time bubble listeners run. Row focus return lands with
  // E7.2 row keyboard navigation.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      setSelectedTaskId((current) => (current === null ? current : null));
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const memberNameById = useMemo(
    () => new Map(members.map((member) => [member.id, member.name])),
    [members],
  );

  const filtered = useMemo(() => {
    // OR within a group, AND across groups (E17.2). The pinned project
    // behaves as a fixed single-value project filter.
    const effectiveProject = pinnedProjectId ? [pinnedProjectId] : projectFilter;
    const query = search.trim().toLowerCase();
    const byFilters = tasks
      .filter((task) => statusFilter.length === 0 || statusFilter.includes(task.status))
      .filter((task) => priorityFilter.length === 0 || priorityFilter.includes(task.priority))
      .filter(
        (task) =>
          effectiveProject.length === 0 ||
          (task.projectId !== null && effectiveProject.includes(task.projectId)),
      )
      .filter(
        (task) =>
          storyFilter.length === 0 || (task.storyId !== null && storyFilter.includes(task.storyId)),
      )
      .filter(
        (task) =>
          assigneeFilter.length === 0 || (task.assigneeId !== null && assigneeFilter.includes(task.assigneeId)),
      )
      .filter((task) => labelFilter.length === 0 || labelFilter.some((id) => task.labelIds.includes(id)))
      .filter((task) => rowDisplay.showCompleted || task.status !== "done")
      .filter(
        (task) =>
          query === "" ||
          task.title.toLowerCase().includes(query) ||
          task.description.toLowerCase().includes(query) ||
          taskDisplayKey(task.id).toLowerCase().includes(query) ||
          (task.assigneeId
            ? (memberNameById.get(task.assigneeId) ?? "").toLowerCase().includes(query)
            : false),
      );
    const sorted = [...byFilters];
    if (rowDisplay.ordering === "due_asc") {
      sorted.sort(sortByDueThenPriority);
    } else {
      // Latest due date first; ties fall back to the usual priority/title order.
      sorted.sort((a, b) => {
        const dueCompare = a.dueDate === b.dueDate ? 0 : a.dueDate > b.dueDate ? -1 : 1;
        return dueCompare !== 0 ? dueCompare : sortByDueThenPriority(a, b);
      });
    }
    return sorted;
  }, [tasks, statusFilter, priorityFilter, projectFilter, pinnedProjectId, storyFilter, assigneeFilter, labelFilter, rowDisplay, search, memberNameById]);

  const hasActiveFilters =
    statusFilter.length > 0 ||
    priorityFilter.length > 0 ||
    (pinnedProjectId === null && projectFilter.length > 0) ||
    storyFilter.length > 0 ||
    assigneeFilter.length > 0 ||
    labelFilter.length > 0 ||
    search.trim() !== "";

  /**
   * Direction B: the context panel tracks the selected task (stable across
   * filter changes - panel navigation can target a filtered-out
   * prerequisite). On first data arrival the selection auto-selects the
   * first visible task (mockup-B: the panel starts populated); after that,
   * an explicitly cleared selection (close button / Esc) STAYS cleared.
   * A selection pointing at a deleted task (e.g. via the panel's own ⋯
   * menu) falls back to the first visible task, or clears if none is
   * visible. Adjusted during render - no effect needed (React: adjusting
   * state when props change).
   */
  const [didAutoSelect, setDidAutoSelect] = useState(false);
  const selectedTask = selectedTaskId
    ? (tasks.find((task) => task.id === selectedTaskId) ?? null)
    : null;

  if (selectedTaskId === null && !didAutoSelect && filtered.length > 0) {
    setDidAutoSelect(true);
    setSelectedTaskId(filtered[0].id);
  }

  // Discussion (E15.2): slice the workspace's comments/reactions for the
  // selected task's context panel.
  const selectedComments = useMemo(
    () => (selectedTask ? comments.filter((comment) => comment.taskId === selectedTask.id) : []),
    [comments, selectedTask],
  );
  const selectedReactions = useMemo(() => {
    const ids = new Set(selectedComments.map((comment) => comment.id));
    return reactions.filter((reaction) => ids.has(reaction.commentId));
  }, [reactions, selectedComments]);
  if (selectedTaskId !== null && selectedTask === null) {
    setSelectedTaskId(filtered.length > 0 ? filtered[0].id : null);
  }

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: tasks.length };
    for (const status of TASK_STATUSES) counts[status] = 0;
    for (const task of tasks) counts[task.status] += 1;
    return counts;
  }, [tasks]);

  const priorityCounts = useMemo(() => {
    const counts: Record<string, number> = { all: tasks.length };
    for (const priority of TASK_PRIORITIES) counts[priority] = 0;
    for (const task of tasks) counts[task.priority] += 1;
    return counts;
  }, [tasks]);

  const projectCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (task.projectId) counts.set(task.projectId, (counts.get(task.projectId) ?? 0) + 1);
    }
    return counts;
  }, [tasks]);

  const storyCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (task.storyId) counts.set(task.storyId, (counts.get(task.storyId) ?? 0) + 1);
    }
    return counts;
  }, [tasks]);

  const memberCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (task.assigneeId) counts.set(task.assigneeId, (counts.get(task.assigneeId) ?? 0) + 1);
    }
    return counts;
  }, [tasks]);

  const labelCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      for (const labelId of task.labelIds) {
        counts.set(labelId, (counts.get(labelId) ?? 0) + 1);
      }
    }
    return counts;
  }, [tasks]);

  /** parentId -> {done, total} for the row sub-task chip (E13.2). */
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

  /** id -> Label for row chip resolution (E12.2). */
  const labelById = useMemo(
    () => new Map(labels.map((label) => [label.id, label])),
    [labels],
  );

  /** id -> Project / Story names for the E16.1 row columns + grouping headers. */
  const projectById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const storyById = useMemo(
    () => new Map(stories.map((story) => [story.id, story.name])),
    [stories],
  );

  /**
   * Final ordered rows (E16.1): the filtered list, nested under parents when
   * "Show sub-tasks" is on. When grouping is active these are bucketed into
   * `groups` (rendered with section headers); otherwise `groups` is null and
   * the flat list renders as the single <ul role="listbox"> (the e2e default
   * contract).
   */
  const rows = useMemo<TaskRowEntry[]>(
    () =>
      rowDisplay.showSubTasks
        ? nestSubTasks(filtered)
        : filtered.map((task) => ({ task, depth: 0 })),
    [filtered, rowDisplay.showSubTasks],
  );

  const groups = useMemo(() => {
    if (rowDisplay.grouping === "none") return null;
    const meta = (task: Task): { key: string; label: string; icon: ReactNode } => {
      switch (rowDisplay.grouping) {
        case "status":
          return {
            key: task.status,
            label: STATUS_META[task.status].label,
            icon: <StatusIcon status={task.status} className="h-3.5 w-3.5" />,
          };
        case "priority":
          return {
            key: task.priority,
            label: PRIORITY_META[task.priority].label,
            icon: <PriorityIcon priority={task.priority} className="h-3.5 w-3.5" />,
          };
        case "project":
          return {
            key: task.projectId ?? "none",
            label: (task.projectId && projectById.get(task.projectId)) || "No project",
            icon: <FolderIcon className="h-3.5 w-3.5" />,
          };
        default:
          return {
            key: task.storyId ?? "none",
            label: (task.storyId && storyById.get(task.storyId)) || "No story",
            icon: <FolderIcon className="h-3.5 w-3.5" />,
          };
      }
    };
    const buckets = new Map<
      string,
      { key: string; label: string; icon: ReactNode; rows: TaskRowEntry[] }
    >();
    for (const row of rows) {
      const { key, label, icon } = meta(row.task);
      const bucket = buckets.get(key) ?? { key, label, icon, rows: [] };
      bucket.rows.push(row);
      buckets.set(key, bucket);
    }
    const list = [...buckets.values()];
    if (rowDisplay.grouping === "status" || rowDisplay.grouping === "priority") {
      const order = (rowDisplay.grouping === "status" ? TASK_STATUSES : TASK_PRIORITIES) as readonly string[];
      const index = (key: string) => {
        const i = order.indexOf(key);
        return i === -1 ? 999 : i;
      };
      list.sort((a, b) => index(a.key) - index(b.key));
    } else {
      // Project/story: largest group first, then by name; "none" always last.
      list.sort((a, b) => {
        if (a.key === "none") return 1;
        if (b.key === "none") return -1;
        if (b.rows.length !== a.rows.length) return b.rows.length - a.rows.length;
        return a.label.localeCompare(b.label);
      });
    }
    return list;
  }, [rows, rowDisplay.grouping, projectById, storyById]);

  // E7.2 row keyboard navigation (ARCH section 6): j/k/arrows move the E3.5
  // selection (wrapping at the ends - list-nav), Enter focuses the context
  // panel, and the sr-only live region announces "key - title". The panel
  // already follows the selection (direction B), so moving the selection is
  // the whole interaction. Guarded exactly like the P4 timeline handler:
  // not while typing, and not while any dialog or menu owns the keys.
  const selectRowByKeyboard = useCallback((task: Task) => {
    setSelectedTaskId(task.id);
    setNavAnnouncement(`${taskDisplayKey(task.id)} - ${task.title}`);
    requestAnimationFrame(() => {
      document
        .querySelector(`[data-task-id="${task.id}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("input, textarea, select, [contenteditable]")
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      if (rows.length === 0) return;
      // The E3.5 selection is stable across filter changes; when it is not
      // among the visible rows the cursor starts fresh (j first, k last).
      const current = selectedTaskId
        ? rows.findIndex((row) => row.task.id === selectedTaskId)
        : -1;
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        const next = nextNavIndex(current, rows.length);
        if (next >= 0) selectRowByKeyboard(rows[next].task);
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        const next = prevNavIndex(current, rows.length);
        if (next >= 0) selectRowByKeyboard(rows[next].task);
      } else if (event.key === "Enter" && selectedTaskId) {
        // "Select into the panel": the panel content already tracks the
        // selection, so the keyboard-visible effect is focus landing in it
        // (static column at 1100px+, slide-over below).
        const panel = document.querySelector(
          '[role="complementary"][aria-label="Task context"]',
        );
        if (panel instanceof HTMLElement) {
          event.preventDefault();
          panel.focus();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rows, selectedTaskId, selectRowByKeyboard]);

  /**
   * Right-click context menu options (E7.2): the same capabilities as the
   * row's hover actions - status/priority quick-edit, Edit, Delete - routed
   * through the same handlers, so the menu never drifts from the row.
   */
  const buildCtxOptions = (task: Task): ContextMenuOption[] => {
    const blocked = blockingDependencyTitles(task, tasks).length > 0;
    // E39.7 §6: the menu mirrors the row - a Developer gets the Status and
    // Priority groups only on their own tasks, and Delete never.
    const editable = caps.editTask(task);
    return [
      ...(editable
        ? [
            {
              label: "Edit",
              icon: <PencilIcon className="h-3.5 w-3.5" />,
              group: "Task",
              onSelect: () => onEdit(task),
            } satisfies ContextMenuOption,
          ]
        : []),
      ...(caps.deleteTask
        ? [
            {
              label: "Delete",
              icon: <TrashIcon className="h-3.5 w-3.5" />,
              danger: true,
              onSelect: () => onDelete(task),
            } satisfies ContextMenuOption,
          ]
        : []),
      ...(editable
        ? STATUS_ORDER.map(
            (status) =>
              ({
                label: STATUS_META[status].label,
                icon: <StatusIcon status={status} className="h-3.5 w-3.5" />,
                group: "Status",
                checked: task.status === status,
                disabled: status === "done" && blocked,
                disabledReason:
                  status === "done" && blocked ? "Waiting on prerequisites" : undefined,
                onSelect: () => onStatusChange(task, status),
              }) satisfies ContextMenuOption,
          )
        : []),
      ...(editable
        ? PRIORITY_ORDER.map(
            (priority) =>
              ({
                label: PRIORITY_META[priority].label,
                icon: <PriorityIcon priority={priority} className="h-3.5 w-3.5" />,
                group: "Priority",
                checked: task.priority === priority,
                onSelect: () => onPriorityChange(task, priority),
              }) satisfies ContextMenuOption,
          )
        : []),
    ];
  };

  /** Render one row (shared by the flat list and every group). */
  const renderRow = (entry: TaskRowEntry) => {
    const { task, depth } = entry;
    // E39.7 §6: per-task gating. Withholding a handler is how a row goes
    // read-only (TaskRow renders passive icons and no hover actions when the
    // handlers are absent), and the right-click menu only opens when there is
    // something in it to show.
    const editable = caps.editTask(task);
    return (
      <TaskRow
        key={task.id}
        task={task}
        depth={depth}
        columns={rowDisplay.columns}
        assigneeName={task.assigneeId ? memberNameById.get(task.assigneeId) : undefined}
        projectName={task.projectId ? projectById.get(task.projectId) : undefined}
        storyName={task.storyId ? storyById.get(task.storyId) : undefined}
        labels={task.labelIds
          .map((id) => labelById.get(id))
          .filter((label): label is Label => label !== undefined)}
        blockedByTitles={blockingDependencyTitles(task, tasks)}
        subTasks={subTaskStats.get(task.id)}
        selected={task.id === selectedTaskId}
        onSelect={(next) => setSelectedTaskId(next.id)}
        onStatusChange={editable ? onStatusChange : undefined}
        onPriorityChange={editable ? onPriorityChange : undefined}
        onEdit={editable ? onEdit : undefined}
        onDelete={caps.deleteTask ? onDelete : undefined}
        onContextMenu={
          editable || caps.deleteTask
            ? (row, x, y) => setCtxMenu({ task: row, x, y })
            : undefined
        }
      />
    );
  };

  /** One count per selected value (E17.2: multi-select groups). */
  const activeFilterCount =
    statusFilter.length +
    priorityFilter.length +
    (pinnedProjectId === null ? projectFilter.length : 0) +
    storyFilter.length +
    assigneeFilter.length +
    labelFilter.length;

  /** One removable chip per selected value (E17.2); each chip clears only its
      value. The ariaLabel doubles as the chip key, so it carries the value. */
  const activeChips: { label: string; ariaLabel: string; onClear: () => void }[] = [];
  if (search.trim() !== "") {
    activeChips.push({
      label: search.trim(),
      ariaLabel: "Clear search filter",
      onClear: () => onSearchChange(""),
    });
  }
  for (const status of statusFilter) {
    activeChips.push({
      label: STATUS_META[status].label,
      ariaLabel: `Clear status filter: ${STATUS_META[status].label}`,
      onClear: () => setStatusFilter((current) => current.filter((value) => value !== status)),
    });
  }
  for (const priority of priorityFilter) {
    activeChips.push({
      label: PRIORITY_META[priority].label,
      ariaLabel: `Clear priority filter: ${PRIORITY_META[priority].label}`,
      onClear: () =>
        setPriorityFilter((current) => current.filter((value) => value !== priority)),
    });
  }
  if (pinnedProjectId === null) {
    for (const projectId of projectFilter) {
      const name = projects.find((project) => project.id === projectId)?.name;
      if (name) {
        activeChips.push({
          label: name,
          ariaLabel: `Clear project filter: ${name}`,
          onClear: () =>
            setProjectFilter((current) => current.filter((value) => value !== projectId)),
        });
      }
    }
  }
  for (const storyId of storyFilter) {
    const name = stories.find((story) => story.id === storyId)?.name;
    if (name) {
      activeChips.push({
        label: name,
        ariaLabel: `Clear story filter: ${name}`,
        onClear: () => setStoryFilter((current) => current.filter((value) => value !== storyId)),
      });
    }
  }
  for (const assigneeId of assigneeFilter) {
    const name = members.find((member) => member.id === assigneeId)?.name;
    if (name) {
      activeChips.push({
        label: name,
        ariaLabel: `Clear assignee filter: ${name}`,
        onClear: () => setMemberFilter((current) => current.filter((value) => value !== assigneeId)),
      });
    }
  }
  for (const labelId of labelFilter) {
    const name = labels.find((label) => label.id === labelId)?.name;
    if (name) {
      activeChips.push({
        label: name,
        ariaLabel: `Clear label filter: ${name}`,
        onClear: () => setLabelFilter((current) => current.filter((value) => value !== labelId)),
      });
    }
  }

  /** Nested Filter menu (E20.3, modern filter popover): one collapsible
      section row per attribute - icon, label, active-value count badge and
      chevron - with the values rendered indented beneath (multi-select,
      keep-open, per E17.2). A section opens while it has active values;
      when none do, the first section (Status) opens. Explicit user toggles
      persist across openings. The Project section is hidden while a project
      is pinned (same semantics as before). Contracts #14/#15 (search,
      Clear filters) are untouched. */
  const sectionOrder = [
    "Status",
    "Priority",
    ...(pinnedProjectId === null ? ["Project"] : []),
    "Story",
    "Assignee",
    "Labels",
  ];
  const sectionInfo = (key: string): { active: number; icon: ReactNode } => {
    switch (key) {
      case "Status":
        return {
          active: statusFilter.length,
          icon: <StatusInProgressIcon className="h-3.5 w-3.5" />,
        };
      case "Priority":
        return {
          active: priorityFilter.length,
          icon: <PriorityIcon priority="high" className="h-3.5 w-3.5" />,
        };
      case "Project":
        return { active: projectFilter.length, icon: <FolderIcon className="h-3.5 w-3.5" /> };
      case "Story":
        return { active: storyFilter.length, icon: <TargetIcon className="h-3.5 w-3.5" /> };
      case "Assignee":
        return { active: assigneeFilter.length, icon: <TeamIcon className="h-3.5 w-3.5" /> };
      default:
        return { active: labelFilter.length, icon: <TagIcon className="h-3.5 w-3.5" /> };
    }
  };
  const firstOpenSection = sectionOrder.find((key) => sectionInfo(key).active > 0) ?? "Status";
  const sectionHeader = (key: string): MenuOption => {
    const { active, icon } = sectionInfo(key);
    const explicit = sectionToggles[key];
    const collapsed =
      explicit !== undefined ? explicit : active === 0 && key !== firstOpenSection;
    return {
      group: key,
      sectionHeader: true,
      label: key,
      icon,
      collapsed,
      keepOpen: true,
      detail: active > 0 ? active : undefined,
      onSelect: () => setSectionToggles((current) => ({ ...current, [key]: !collapsed })),
    };
  };

  const filterOptions: MenuOption[] = [
    sectionHeader("Status"),
    {
      group: "Status",
      label: "All statuses",
      checked: statusFilter.length === 0,
      keepOpen: true,
      onSelect: () => setStatusFilter([]),
      detail: statusCounts.all,
    },
    ...TASK_STATUSES.map((status): MenuOption => ({
      group: "Status",
      label: STATUS_META[status].label,
      icon: <StatusIcon status={status} className="h-3.5 w-3.5" />,
      checked: statusFilter.includes(status),
      keepOpen: true,
      onSelect: () => setStatusFilter((current) => toggleValue(current, status)),
      detail: statusCounts[status],
    })),
    sectionHeader("Priority"),
    {
      group: "Priority",
      label: "All priorities",
      checked: priorityFilter.length === 0,
      keepOpen: true,
      onSelect: () => setPriorityFilter([]),
      detail: priorityCounts.all,
    },
    ...TASK_PRIORITIES.map((priority): MenuOption => ({
      group: "Priority",
      label: PRIORITY_META[priority].label,
      icon: <PriorityIcon priority={priority} className="h-3.5 w-3.5" />,
      checked: priorityFilter.includes(priority),
      keepOpen: true,
      onSelect: () => setPriorityFilter((current) => toggleValue(current, priority)),
      detail: priorityCounts[priority],
    })),
  ];
  if (pinnedProjectId === null) {
    filterOptions.push(sectionHeader("Project"));
    filterOptions.push({
      group: "Project",
      label: "All projects",
      checked: projectFilter.length === 0,
      keepOpen: true,
      onSelect: () => setProjectFilter([]),
      detail: tasks.length,
    });
    for (const project of projects) {
      filterOptions.push({
        group: "Project",
        label: project.name,
        checked: projectFilter.includes(project.id),
        keepOpen: true,
        onSelect: () => setProjectFilter((current) => toggleValue(current, project.id)),
        detail: projectCounts.get(project.id) ?? 0,
      });
    }
  }
  filterOptions.push(sectionHeader("Story"));
  filterOptions.push({
    group: "Story",
    label: "All stories",
    checked: storyFilter.length === 0,
    keepOpen: true,
    onSelect: () => setStoryFilter([]),
    detail: tasks.length,
  });
  for (const story of stories) {
    filterOptions.push({
      group: "Story",
      label: story.name,
      checked: storyFilter.includes(story.id),
      keepOpen: true,
      onSelect: () => setStoryFilter((current) => toggleValue(current, story.id)),
      detail: storyCounts.get(story.id) ?? 0,
    });
  }
  filterOptions.push(sectionHeader("Assignee"));
  filterOptions.push({
    group: "Assignee",
    label: "All assignees",
    checked: assigneeFilter.length === 0,
    keepOpen: true,
    onSelect: () => setMemberFilter([]),
    detail: tasks.length,
  });
  for (const member of members) {
    filterOptions.push({
      group: "Assignee",
      label: member.name,
      checked: assigneeFilter.includes(member.id),
      keepOpen: true,
      onSelect: () => setMemberFilter((current) => toggleValue(current, member.id)),
      detail: memberCounts.get(member.id) ?? 0,
    });
  }
  // Labels: the group is always shown so "All labels" is reachable even with
  // no labels yet (empty groups would render a bare header otherwise).
  const sortedLabels = [...labels].sort((a, b) => a.name.localeCompare(b.name));
  filterOptions.push(sectionHeader("Labels"));
  filterOptions.push({
    group: "Labels",
    label: "All labels",
    checked: labelFilter.length === 0,
    keepOpen: true,
    onSelect: () => setLabelFilter([]),
    detail: tasks.length,
  });
  for (const label of sortedLabels) {
    filterOptions.push({
      group: "Labels",
      label: label.name,
      icon: (
        <span
          aria-hidden
          className="h-2.5 w-2.5 rounded-full"
          style={{ backgroundColor: label.color }}
        />
      ),
      checked: labelFilter.includes(label.id),
      keepOpen: true,
      onSelect: () => setLabelFilter((current) => toggleValue(current, label.id)),
      detail: labelCounts.get(label.id) ?? 0,
    });
  }

  /**
   * Display menu (E16.1): columns, grouping, ordering (the former Sort menu,
   * folded in - one modern-app Display menu, no duplicate affordances),
   * completed-issues visibility, sub-task nesting, and the list/board layout.
   * Column toggles stay open after a pick so several can change in one opening.
   */
  const displayOptions: MenuOption[] = [
    ...DISPLAY_COLUMN_ORDER.map((key): MenuOption => ({
      group: "Display properties",
      label: DISPLAY_COLUMN_LABELS[key],
      checked: rowDisplay.columns[key],
      keepOpen: true,
      onSelect: () => setColumn(key, !rowDisplay.columns[key]),
    })),
    ...GROUPING_KEYS.map((key): MenuOption => ({
      group: "Grouping",
      label: GROUPING_LABELS[key],
      checked: rowDisplay.grouping === key,
      onSelect: () => setGrouping(key),
    })),
    ...ORDERING_KEYS.map((key): MenuOption => ({
      group: "Ordering",
      label: ORDERING_LABELS[key],
      checked: rowDisplay.ordering === key,
      onSelect: () => setOrdering(key),
    })),
    {
      group: "Completed issues",
      label: "All issues",
      checked: rowDisplay.showCompleted,
      onSelect: () => setShowCompleted(true),
    },
    {
      label: "Hide done",
      checked: !rowDisplay.showCompleted,
      onSelect: () => setShowCompleted(false),
    },
    {
      label: "Show sub-tasks",
      checked: rowDisplay.showSubTasks,
      onSelect: () => setShowSubTasks(!rowDisplay.showSubTasks),
    },
    {
      group: "Layout",
      label: "List",
      // The Tasks view itself is the list; Board navigates to the Kanban view.
      checked: true,
      onSelect: () => undefined,
    },
    {
      label: "Board",
      onSelect: onOpenBoard,
    },
  ];

  function clearFilters() {
    // Contract #15: clears every selected value plus the search.
    setStatusFilter([]);
    setPriorityFilter([]);
    setProjectFilter([]);
    setStoryFilter([]);
    setMemberFilter([]);
    setLabelFilter([]);
    onSearchChange("");
  }

  return (
    <div className="flex h-full min-h-0">
      {/* List column: the workbench's only scroll region (mockup-B .wrap) */}
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="px-4 pb-6 pt-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3 md:hidden">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-tx1">Tasks</h1>
        </div>
        <button type="button" className={buttonPrimary} onClick={onNewTask}>
          <PlusIcon className="h-4 w-4" />
          New task
        </button>
      </div>

      {tasks.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 md:mt-0">
          {/* Mobile-only search (E9.2): at md+ the topbar's #filter-search is
              the view search; this input serves <768px where the topbar is
              hidden. Same shell state, distinct id - no duplicate ids. */}
          <div className="relative md:hidden">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tx3" />
            <input
              id="filter-search-mobile"
              type="search"
              aria-label="Search tasks"
              placeholder="Search tasks…"
              className="w-[230px] max-w-full rounded-md border border-hairline bg-surface py-1 pl-8 pr-2 text-[12px] text-tx1 placeholder:text-tx4 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/40"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          </div>
          <Menu
            buttonLabel="Filter"
            buttonClassName={`${buttonSecondary} py-1 text-[11px]`}
            panelClassName="w-64"
            options={filterOptions}
            button={
              <>
                <FilterIcon className="h-3.5 w-3.5" />
                Filter
                {activeFilterCount > 0 ? (
                  <span className="tabular rounded bg-accent px-1.5 font-mono text-[10px] font-medium leading-4 text-accent-ink">
                    {activeFilterCount}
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
          {activeChips.map((chip) => (
            <span
              key={chip.ariaLabel}
              className="inline-flex items-center gap-1 rounded border border-hairline bg-surface py-0.5 pl-2.5 pr-1 text-[11px] text-tx2"
            >
              {chip.label}
              <button
                type="button"
                aria-label={chip.ariaLabel}
                title={chip.ariaLabel}
                className="flex h-4 w-4 items-center justify-center rounded text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                onClick={chip.onClear}
              >
                <XIcon className="h-3 w-3" />
              </button>
            </span>
          ))}
          {hasActiveFilters ? (
            <button type="button" className={buttonGhost} onClick={clearFilters}>
              Clear filters
            </button>
          ) : null}
          <p className="tabular ml-auto text-[11px] text-tx3" aria-live="polite">
            Showing {filtered.length} of {tasks.length}
          </p>
        </div>
      ) : null}

      {tasks.length === 0 ? (
        <EmptyState
          className="mt-4"
          icon={<InboxIcon className="h-5 w-5" />}
          text="No tasks yet"
          action={
            <button type="button" className={buttonPrimary} onClick={onNewTask}>
              <PlusIcon className="h-4 w-4" />
              Create a task
            </button>
          }
        />
      ) : (
        <>
        {/* E25 header row: one quiet label row above the data rows, aligned
            to the TaskRow cells and gated by the same Display columns. */}
        {filtered.length > 0 ? (
          <ListHeaderRow>
            {rowDisplay.columns.status && <span className="w-6 shrink-0" aria-hidden="true" />}
            {rowDisplay.columns.priority && <span className="w-6 shrink-0" aria-hidden="true" />}
            {rowDisplay.columns.id && <span className="w-[84px] shrink-0" aria-hidden="true" />}
            <span className="min-w-0 flex-1">Task</span>
            {rowDisplay.columns.assignee && (
              /* E29.1: fixed w-20 (was w-28) - mirrors the TaskRow assignee
                 cell; E30.5: the cell is lg:w-8 (avatar-only) at lg+, so the
                 label gives way to an empty w-8 spacer there. */
              <>
                <span className="hidden w-20 shrink-0 md:block lg:hidden">Assignee</span>
                <span className="hidden w-8 shrink-0 lg:block" aria-hidden="true" />
              </>
            )}
            {rowDisplay.columns.project && (
              <span className="hidden w-28 shrink-0 md:block">Project</span>
            )}
            {rowDisplay.columns.story && (
              <span className="hidden w-28 shrink-0 md:block">Story</span>
            )}
            {rowDisplay.columns.due && (
              <span className="hidden w-20 shrink-0 text-right sm:block">Due</span>
            )}
            {rowDisplay.columns.timeInStatus && (
              <span className="hidden w-14 shrink-0 text-right lg:block">In status</span>
            )}
            {rowDisplay.columns.created && (
              <span className="hidden w-16 shrink-0 text-right lg:block">Created</span>
            )}
            {rowDisplay.columns.updated && (
              <span className="hidden w-16 shrink-0 text-right lg:block">Updated</span>
            )}
          </ListHeaderRow>
        ) : null}
        <div className="mt-2.5">
          {filtered.length === 0 ? (
            <EmptyState
              icon={<SearchIcon className="h-5 w-5" />}
              text="No tasks match the current filters"
              action={
                <button type="button" className={buttonSecondary} onClick={clearFilters}>
                  Clear filters
                </button>
              }
            />
          ) : (
              groups === null ? (
                /* Flat list (the default): the e2e's single listbox contract.
                   With "Show sub-tasks" on, `rows` carries nested entries. */
                <ul role="listbox" aria-label="Tasks" className="divide-y divide-hairline">
                  {rows.map(renderRow)}
                </ul>
              ) : (
                /* Grouped (E16.1): one quiet section header + hairline list
                   per bucket, in the menu-defined group order. */
                <div>
                  {groups.map((group) => (
                    <section key={group.key} aria-label={group.label}>
                      <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-3.5 text-[11px] font-medium text-tx2">
                        {group.icon}
                        <span>{group.label}</span>
                        <span className="tabular text-tx3">{group.rows.length}</span>
                      </div>
                      <ul className="divide-y divide-hairline">
                        {group.rows.map(renderRow)}
                      </ul>
                    </section>
                  ))}
                </div>
              )
            )}
        </div>
        </>
      )}
      </div>
    </div>

    {/*
      Context panel (mockup-B .panel): a sibling scroll region - the shared
      TaskContextPane shell (E27.2; extracted byte-identical so the entity
      views host the same panel in E27.3/E27.4). At >=1100px it is the inline
      420px column; below that it detaches to a fixed right slide-over only
      while a task is selected (E3.3 AC6). The Enter-key focus effect above
      queries this same role/label - unchanged by the extraction.
    */}
    <TaskContextPane open={paneOpen} selected={selectedTask !== null}>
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
          onPostComment={onPostComment}
          onToggleReaction={onToggleReaction}
          onDeleteComment={onDeleteComment}
          onTaskLabelChange={onTaskLabelChange}
          onCreateLabel={onCreateLabel}
          onDeleteLabel={onDeleteLabel}
          onOpenTask={(next) => setSelectedTaskId(next.id)}
          onClose={() => setSelectedTaskId(null)}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      )}
    </TaskContextPane>

    {/* E7.2: the row-cursor announcement for screen readers, and the
        right-click context menu (portaled to <body> by ContextMenu). */}
    <div role="status" aria-live="polite" className="sr-only">
      {navAnnouncement}
    </div>
    {ctxMenu ? (
      <ContextMenu
        x={ctxMenu.x}
        y={ctxMenu.y}
        label={`Actions for ${ctxMenu.task.title}`}
        options={buildCtxOptions(ctxMenu.task)}
        onClose={() => setCtxMenu(null)}
      />
    ) : null}
  </div>
  );
}
