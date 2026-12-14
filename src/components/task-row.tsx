"use client";

import { daysUntil, formatDay, formatDueDate, formatDurationSince, formatTimestamp } from "@/lib/dates";
import { taskDisplayKey } from "@/lib/ids";
import { DUE_TONE_CLASS, dueInfo } from "@/lib/tasks";
import { DEFAULT_ROW_DISPLAY, type DisplayColumnKey } from "@/lib/row-display";
import { iconButton } from "@/lib/styles";
import { ROW_ACTION_REVEAL, ROW_ACTION_SLOT } from "./list-pane";
import type { Label, Task, TaskPriority, TaskStatus } from "@/lib/types";
import { Avatar } from "./avatar";
import { LabelChip } from "./label-chip";
import { Menu, type MenuOption } from "./menu";
import { PriorityIcon, PRIORITY_META, PRIORITY_ORDER } from "./priority-icon";
import { StatusIcon, STATUS_META, STATUS_ORDER } from "./status-icon";
import { Tooltip } from "./tooltip";
import { LinkIcon, PencilIcon, SubTasksIcon, TrashIcon } from "./icons";

interface TaskRowProps {
  task: Task;
  /** Display name of the task member, when one is assigned. */
  assigneeName?: string;
  /** Titles of the unfinished prerequisites, when the task is blocked. */
  blockedByTitles?: string[];
  /** Highlight the row as selected (accent bar + surface) and announce it. */
  selected?: boolean;
  /** Row click / Enter selects the task (the context panel receives it). */
  onSelect?: (task: Task) => void;
  /**
   * Quick-edit handlers: when provided (list rows), the status and priority
   * icons become menu triggers (E2.3). Compact rows in drill-downs/panels
   * keep passive icons - the list owns editing.
   */
  onStatusChange?: (task: Task, status: TaskStatus) => void;
  onPriorityChange?: (task: Task, priority: TaskPriority) => void;
  /**
   * Hover actions render only when both handlers are provided (the workbench
   * list). Compact drill-down rows pass nothing and stay read-only.
   */
  onEdit?: (task: Task) => void;
  onDelete?: (task: Task) => void;
  /**
   * Resolved labels for the task (E12.2): rendered as chips after the title -
   * max two, then a "+n" overflow (the full set is in the context panel).
   * Omit for rows without label context (e.g. legacy fixtures in tests).
   */
  labels?: Label[];
  /**
   * Sub-task progress (E13.2): rendered as a quiet count chip (icon +
   * n/m) after the title when the task has sub-tasks.
   */
  subTasks?: { done: number; total: number };
  /** "list" = 44px flagship rows; "compact" = 36px rows for drill-downs. */
  variant?: "list" | "compact";
  /**
   * Display columns (E16.1) for list rows: which of the toggleable columns to
   * render. When omitted, list rows use the shipped layout and compact rows
   * keep their current minimal set.
   */
  columns?: Record<DisplayColumnKey, boolean>;
  /** Nesting depth (E16.1): 0 = top-level, 1+ = indented sub-task. */
  depth?: number;
  /** Owning project name (E16.1 "Project" column), when one is linked. */
  projectName?: string;
  /** Owning story name (E16.1 "Story" column), when one is linked. */
  storyName?: string;
  /**
   * Right-click handler (E7.2): the row suppresses the native context menu
   * and opens the view's task context menu at the pointer. Provided only for
   * full (non-compact) rows in the workbench list.
   */
  onContextMenu?: (task: Task, x: number, y: number) => void;
}

// Row-level focus ring (focus-visible only, inset to the row).
const focusRingRow =
  "focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-inset";

/**
 * The 24px cell the status and priority glyphs occupy - the same box the
 * quick-edit Menu trigger takes (`iconButton` = `h-6 w-6`), and the same width
 * the view's header row reserves (`w-6`). E39.7: the passive (non-editable)
 * path used to render a bare `h-4 w-4` icon inside Tooltip's plain
 * `inline-flex` span, i.e. a 16px cell, so a read-only row's title started
 * 16px left of every editable row's and of the header's "Task" label. The
 * glyph keeps its 16px size; only the CELL is standardised, so the title
 * column - and everything right of it - forms one vertical line per row.
 */
const ICON_CELL = "flex h-6 w-6 shrink-0 items-center justify-center";

/**
 * The modern-app task row (PV §4.2, direction B): status icon, priority
 * icon, key, title, member, due - single line, borderless, hairline
 * separated, no pill badges, no description snippet (E10.3): the full
 * definition lives in the context panel and the definition page.
 * Hover-revealed actions stay in the DOM (opacity, never display:none) so
 * they remain accessible and e2e-actionable.
 */
export function TaskRow({
  task,
  assigneeName,
  blockedByTitles = [],
  selected = false,
  onSelect,
  onStatusChange,
  onPriorityChange,
  onEdit,
  onDelete,
  labels = [],
  subTasks,
  variant = "list",
  columns,
  depth = 0,
  projectName,
  storyName,
  onContextMenu,
}: TaskRowProps) {
  const due = dueInfo(task);
  const done = task.status === "done";
  const overdue = !done && (daysUntil(task.dueDate) ?? 0) < 0;
  const blocked = blockedByTitles.length > 0;
  const compact = variant === "compact";
  const interactive = !compact;

  /**
   * Whether a display column renders (E16.1). List rows honor the passed
   * `columns` (falling back to the shipped layout); compact drill-down rows
   * keep the current minimal set regardless of `columns`.
   */
  const show = (key: DisplayColumnKey): boolean => {
    if (compact) {
      const compactCols: Record<DisplayColumnKey, boolean> = {
        id: true,
        status: true,
        priority: true,
        assignee: true,
        project: false,
        story: false,
        due: false,
        labels: true,
        timeInStatus: false,
        created: false,
        updated: false,
      };
      return compactCols[key];
    }
    return (columns ?? DEFAULT_ROW_DISPLAY.columns)[key];
  };

  const statusOptions: MenuOption[] =
    interactive && onStatusChange
      ? STATUS_ORDER.map((status) => ({
          label: STATUS_META[status].label,
          icon: <StatusIcon status={status} className="h-3.5 w-3.5" />,
          checked: task.status === status,
          // Same blocked derivation as the edit form (canMarkDone).
          disabled: status === "done" && blocked,
          disabledReason:
            status === "done" && blocked ? "Waiting on prerequisites" : undefined,
          onSelect: () => onStatusChange(task, status),
        }))
      : [];

  const priorityOptions: MenuOption[] =
    interactive && onPriorityChange
      ? PRIORITY_ORDER.map((priority) => ({
          label: PRIORITY_META[priority].label,
          icon: <PriorityIcon priority={priority} className="h-3.5 w-3.5" />,
          checked: task.priority === priority,
          onSelect: () => onPriorityChange(task, priority),
        }))
      : [];

  const rowAction = (event: { stopPropagation: () => void }, action: () => void) => {
    event.stopPropagation();
    action();
  };

  return (
    <li
      role="option"
      aria-selected={selected}
      tabIndex={0}
      data-task-id={task.id}
      onClick={onSelect ? () => onSelect(task) : undefined}
      onContextMenu={(event) => {
        if (onContextMenu) {
          event.preventDefault();
          onContextMenu(task, event.clientX, event.clientY);
        }
      }}
      onKeyDown={(event) => {
        // Only the row itself (not the inner menu/action buttons) selects.
        if (event.key === "Enter" && onSelect && event.target === event.currentTarget) {
          event.preventDefault();
          onSelect(task);
        }
      }}
      className={`group relative flex cursor-default select-none flex-col outline-none ${focusRingRow} ${
        selected
          ? "bg-accent-soft before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent"
          : onSelect
            ? "hover:bg-surface-hover/60"
            : ""
      } ${overdue && !selected ? "bg-warning/[0.04]" : ""}`}
    >
      <div
        className={`flex items-center gap-2.5 pr-2 ${compact ? "h-9" : "min-h-11"}`}
        style={{ paddingLeft: 8 + depth * 16 }}
      >
        {/*
          Status / priority quick-edit (E2.3): icon triggers open a portaled
          menu; the wrapper swallows the click so icon use never changes the
          row selection. Passive icons when no handlers are provided. Each
          column is gated by the E16.1 display columns.

          E39.7 alignment fix: BOTH paths occupy the same 24px cell. The Menu
          trigger is an `iconButton` (h-6 w-6); the passive glyph used to be a
          bare h-4 w-4 icon inside Tooltip's plain inline-flex span - 16px, so
          the title (and every column after it) started 8px left per glyph.
          That was invisible before E39.7 because the Tasks list always passed
          the quick-edit handlers; role-gating made the passive path reachable
          for the first time (a Developer's read-only rows), and the titles
          stopped forming a vertical line. The header reserves w-6 for each.
        */}
        {show("status") && (statusOptions.length > 0 ? (
          <span onClick={(event) => event.stopPropagation()}>
            <Tooltip label={STATUS_META[task.status].label}>
              <Menu
                buttonLabel={`Set status of ${task.title}`}
                buttonClassName={iconButton}
                panelClassName="w-48"
                options={statusOptions}
                button={<StatusIcon status={task.status} className="h-4 w-4" />}
              />
            </Tooltip>
          </span>
        ) : (
          <span className={ICON_CELL}>
            <Tooltip label={STATUS_META[task.status].label} ariaLabel={STATUS_META[task.status].label}>
              <StatusIcon status={task.status} className="h-4 w-4 shrink-0" />
            </Tooltip>
          </span>
        ))}
        {show("priority") && (priorityOptions.length > 0 ? (
          <span onClick={(event) => event.stopPropagation()}>
            <Tooltip label={PRIORITY_META[task.priority].label}>
              <Menu
                buttonLabel={`Set priority of ${task.title}`}
                buttonClassName={iconButton}
                panelClassName="w-40"
                options={priorityOptions}
                button={<PriorityIcon priority={task.priority} className="h-4 w-4" />}
              />
            </Tooltip>
          </span>
        ) : (
          <span className={ICON_CELL}>
            <Tooltip label={PRIORITY_META[task.priority].label} ariaLabel={PRIORITY_META[task.priority].label}>
              <PriorityIcon priority={task.priority} className="h-4 w-4 shrink-0" />
            </Tooltip>
          </span>
        ))}
        {/* Fixed-width key cell (E10.4): the key renders the id namespace prefix (KWB-/BB-),
            so every row's title starts at the same x-offset. */}
        {show("id") && (
          <span className="w-[84px] shrink-0 truncate text-[11px] tabular-nums text-tx3">
            {taskDisplayKey(task.id)}
          </span>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h3
            className={`min-w-0 truncate text-[12px] font-medium leading-[18px] ${
              done ? "text-tx3" : "text-tx1"
            }`}
          >
            {task.title}
          </h3>
          {show("labels") && labels.length > 0 ? (
            <span
              className="flex shrink-0 items-center gap-1"
              aria-label={`Labels: ${labels.map((label) => label.name).join(", ")}`}
            >
              {labels.slice(0, 2).map((label) => (
                <LabelChip key={label.id} label={label} />
              ))}
              {labels.length > 2 ? (
                <span
                  title={labels.slice(2).map((label) => label.name).join(", ")}
                  className="text-[10px] tabular-nums text-tx3"
                >
                  +{labels.length - 2}
                </span>
              ) : null}
            </span>
          ) : null}
          {subTasks && subTasks.total > 0 ? (
            <Tooltip
              label={`${subTasks.done} of ${subTasks.total} sub-task${
                subTasks.total === 1 ? "" : "s"
              } done`}
            >
              <span
                className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums text-tx3"
                aria-label={`Sub-tasks: ${subTasks.done} of ${subTasks.total} done`}
              >
                <SubTasksIcon className="h-3.5 w-3.5" />
                {subTasks.done}/{subTasks.total}
              </span>
            </Tooltip>
          ) : null}
          {/* E26(c): the blocked indicator lives in the title cluster (like
              labels/sub-tasks), not as its own column - as a column it had no
              header counterpart, so blocked rows shifted every right-hand
              column. It still gets the tooltip + aria-label. */}
          {blocked ? (
            <Tooltip
              label={`Waiting on ${blockedByTitles.length} prerequisite${
                blockedByTitles.length === 1 ? "" : "s"
              }`}
            >
              <span
                role="img"
                className="shrink-0 text-warning"
                aria-label={`Waiting on: ${blockedByTitles.join(", ")}`}
              >
                <LinkIcon className="h-3.5 w-3.5" />
              </span>
            </Tooltip>
          ) : null}
        </div>
        {show("assignee") && (
          <span
            className={`hidden w-20 shrink-0 items-center gap-1.5 text-[11px] md:flex lg:w-8 ${
              assigneeName ? "text-tx2" : "text-warning"
            }`}
          >
            {assigneeName ? (
              <>
                <Tooltip label={assigneeName} ariaLabel={assigneeName}>
                  <Avatar name={assigneeName} size="sm" />
                </Tooltip>
                {/* Name only in list-only mode (no workbench panel); at lg+
                    the context panel owns the detail, the row keeps the avatar.
                    E29.1: fixed w-20 column (was w-28; header mirrors it);
                    E30.5: lg:w-8 (avatar-only at lg+) so the title gains more
                    width; the header mirrors it with an empty w-8 spacer. */}
                <span className="max-w-[72px] truncate md:inline lg:hidden">{assigneeName}</span>
              </>
            ) : (
              <>
                <span className="md:inline lg:hidden">Unassigned</span>
                <span className="hidden text-tx4 lg:inline" title="Unassigned">
                  —
                </span>
              </>
            )}
          </span>
        )}
        {show("project") && (
          <span
            title={projectName ?? "No project"}
            className="hidden w-28 shrink-0 truncate text-[11px] text-tx2 md:inline"
          >
            {projectName ?? "—"}
          </span>
        )}
        {show("story") && (
          <span
            title={storyName ?? "No story"}
            className="hidden w-28 shrink-0 truncate text-[11px] text-tx2 md:inline"
          >
            {storyName ?? "—"}
          </span>
        )}
        {show("due") && (
          <span
            title={due.text}
            className={`shrink-0 truncate text-right text-[11px] tabular-nums ${DUE_TONE_CLASS[due.tone]} ${
              compact ? "hidden" : "hidden w-20 sm:inline"
            }`}
          >
            {formatDueDate(task.dueDate)}
          </span>
        )}
        {/* Time in status (E14.2): elapsed since statusChangedAt. List rows at
            lg+ only, gated by the E16.1 display column; compact rows omit it
            like member/due. Created/Updated (E16.1) render the same way. */}
        {show("timeInStatus") && !compact ? (
          <span
            title={`In ${STATUS_META[task.status].label} since ${formatTimestamp(task.statusChangedAt)}`}
            className="hidden w-14 shrink-0 text-right text-[11px] tabular-nums text-tx3 lg:inline"
          >
            {formatDurationSince(task.statusChangedAt)}
          </span>
        ) : null}
        {show("created") && (
          <span
            title={`Created ${formatTimestamp(task.createdAt)}`}
            className="hidden w-16 shrink-0 text-right text-[11px] tabular-nums text-tx3 lg:inline"
          >
            {formatDay(task.createdAt)}
          </span>
        )}
        {show("updated") && (
          <span
            title={`Updated ${formatTimestamp(task.updatedAt)}`}
            className="hidden w-16 shrink-0 text-right text-[11px] tabular-nums text-tx3 lg:inline"
          >
            {formatDay(task.updatedAt)}
          </span>
        )}
        {/* Hover-revealed actions: always in the DOM (opacity), exact aria-labels.
            Compact rows omit the gutter entirely - the list owns editing.

            E39.7 §6: each action renders on ITS OWN handler, so the two rows of
            the matrix compose independently - a Developer on their own task gets
            Edit and no Delete ("hidden everywhere"), and on anyone else's (or
            anyone's Unassigned) task neither.

            E39.7 alignment fix: the GUTTER is unconditional for a full row
            (`ROW_ACTION_SLOT`, a fixed 50px right-aligned reservation) and only
            the buttons inside it are conditional. The view's header row reserves
            exactly those 50px once, above every row, so a per-row-conditional
            cluster pulled every right-hand cell (assignee, project, story, due,
            in-status, created, updated) out from under its label - BACKLOG E25's
            "header/row x-geometry identical, 3px tolerance" invariant. A Manager
            passes both handlers, so the two buttons fill the gutter and their
            positions are unchanged. */}
        {!compact ? (
          <span className={`${ROW_ACTION_SLOT} ${ROW_ACTION_REVEAL}`}>
            {onEdit ? (
              <Tooltip label="Edit">
                <button
                  type="button"
                  className={iconButton}
                  aria-label={`Edit task: ${task.title}`}
                  onClick={(event) => rowAction(event, () => onEdit(task))}
                >
                  <PencilIcon className="h-4 w-4" />
                </button>
              </Tooltip>
            ) : null}
            {onDelete ? (
              <Tooltip label="Delete">
                <button
                  type="button"
                  className={`${iconButton} hover:bg-danger/10 hover:text-danger`}
                  aria-label={`Delete task: ${task.title}`}
                  onClick={(event) => rowAction(event, () => onDelete(task))}
                >
                  <TrashIcon className="h-4 w-4" />
                </button>
              </Tooltip>
            ) : null}
          </span>
        ) : null}
      </div>
    </li>
  );
}