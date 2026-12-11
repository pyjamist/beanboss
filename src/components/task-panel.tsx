"use client";

import { useMemo } from "react";
import { formatDueDate, formatDurationSince, formatTimestamp, relativeTime } from "@/lib/dates";
import { displayKey } from "@/lib/ids";
import { MarkdownText } from "./markdown-text";
import { iconButton } from "@/lib/styles";
import { useCapabilities } from "@/lib/use-capabilities";
import type {
  ActivityEvent,
  CommentReaction,
  Label,
  Member,
  Project,
  ReactionEmoji,
  Story,
  Task,
  TaskComment,
} from "@/lib/types";
import { ActivityDot } from "./activity-dot";
import { Avatar } from "./avatar";
import { LabelChip } from "./label-chip";
import { LabelPicker } from "./label-picker";
import { Menu } from "./menu";
import { TaskComments } from "./task-comments";
import { MoreHorizontalIcon, PencilIcon, TrashIcon, XIcon } from "./icons";
import { PriorityIcon, PRIORITY_META } from "./priority-icon";
import { StatusIcon, STATUS_META } from "./status-icon";

interface TaskPanelProps {
  task: Task;
  /** Full task list (resolves prerequisites). */
  tasks: Task[];
  projects: Project[];
  stories: Story[];
  members: Member[];
  /** Feed events (project-scoped); the panel keeps this task's own events. */
  activities: ActivityEvent[];
  /** Workspace labels (wire v1.1) for the picker + chip resolution. */
  labels: Label[];
  /** Immediate label-assignment change (the panel is live, not a draft). */
  onTaskLabelChange: (taskId: string, labelIds: string[]) => void;
  /** Create-on-the-fly; resolves to the new label id (null on failure/dup). */
  onCreateLabel: (name: string, color: string) => Promise<string | null>;
  /** Delete a label entity (unlinks every task). */
  onDeleteLabel: (label: Label) => void;
  /** Discussion (E15.2): this task's comments + their reactions. */
  comments: TaskComment[];
  reactions: CommentReaction[];
  onPostComment: (taskId: string, body: string, authorId: string) => void;
  onToggleReaction: (commentId: string, authorId: string, emoji: ReactionEmoji) => void;
  onDeleteComment: (commentId: string) => void;
  /** Prerequisite rows navigate the selection to the referenced task. */
  onOpenTask: (task: Task) => void;
  /**
   * Clears the selection. In the workbench the close button is CSS-hidden in
   * the static (>=1100px) layout; pass slideOver for a fixed slide-over host
   * (the board, E4.1) where the X must always be visible.
   */
  onClose: () => void;
  /** Fixed slide-over host (board, E4.1): the close X is always visible. */
  slideOver?: boolean;
  /** `⋯` menu entry points - the same paths the row actions use (E3.3). */
  onEdit: (task: Task) => void;
  onDelete: (task: Task) => void;
}

function PropertyRow({
  label,
  muted = false,
  children,
}: {
  label: string;
  muted?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2.5 py-2">
      <span className="shrink-0 text-[11px] text-tx3">{label}</span>
      <span
        className={`flex min-w-0 items-center gap-[7px] justify-end ${
          muted ? "font-mono text-[11px] tabular-nums text-tx3" : "text-[12px] text-tx1"
        }`}
      >
        {children}
      </span>
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mt-[18px] mb-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.075em] text-tx4">
      {children}
    </h3>
  );
}

/**
 * The context panel of the Tasks workbench (mockup-B .panel, direction B):
 * key, title, description, the properties block (status, priority, assignee,
 * due, project, story, created), prerequisites, and the task's own activity.
 * Read-only here; E3.3 layers the click-to-edit menus on these rows.
 */
export function TaskPanel({
  task,
  tasks,
  projects,
  stories,
  members,
  activities,
  labels,
  comments,
  reactions,
  onPostComment,
  onToggleReaction,
  onDeleteComment,
  onTaskLabelChange,
  onCreateLabel,
  onDeleteLabel,
  onOpenTask,
  onClose,
  slideOver = false,
  onEdit,
  onDelete,
}: TaskPanelProps) {
  // E39.7 §6: the panel is a read-only property view for everyone (its rows
  // were never editable controls), so the matrix only bites on the ⋯ menu and
  // the label control. `editable` is the own-assignee rule; `deletable` is
  // Manager-only.
  const caps = useCapabilities();
  const editable = caps.editTask(task);
  const menuOptions = [
    ...(editable
      ? [
          {
            label: "Edit task",
            icon: <PencilIcon className="h-3.5 w-3.5" />,
            onSelect: () => onEdit(task),
          },
        ]
      : []),
    ...(caps.deleteTask
      ? [
          {
            label: "Delete task",
            icon: <TrashIcon className="h-3.5 w-3.5" />,
            onSelect: () => onDelete(task),
          },
        ]
      : []),
  ];
  const member = task.assigneeId ? members.find((item) => item.id === task.assigneeId) : undefined;
  const project = task.projectId ? projects.find((item) => item.id === task.projectId) : undefined;
  const story = task.storyId ? stories.find((item) => item.id === task.storyId) : undefined;
  const assignedLabels = task.labelIds
    .map((id) => labels.find((label) => label.id === id))
    .filter((label): label is Label => label !== undefined);

  const prerequisites = useMemo(
    () =>
      task.dependsOn
        .map((id) => tasks.find((item) => item.id === id))
        .filter((item): item is Task => item !== undefined),
    [task.dependsOn, tasks],
  );

  // E23.2: the reverse of prerequisites - tasks that cannot start until this
  // one is done (same source of truth: their depends_on; no new data).
  const blockedBy = useMemo(
    () => tasks.filter((item) => item.dependsOn.includes(task.id)),
    [tasks, task.id],
  );

  const subTasks = useMemo(
    () => tasks.filter((item) => item.parentId === task.id),
    [tasks, task.id],
  );
  const doneSubTasks = subTasks.filter((item) => item.status === "done").length;
  const subTaskPercent =
    subTasks.length > 0 ? Math.round((doneSubTasks / subTasks.length) * 100) : 0;

  const taskActivity = useMemo(
    () => activities.filter((event) => event.entityId === task.id).slice(0, 6),
    [activities, task.id],
  );

  return (
    <div>
      <div className="flex items-center gap-1">
        <p className="text-[11px] tabular-nums text-tx3">{displayKey(task.id, "BB")}</p>
        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            aria-label="Close task context"
            title="Close"
            onClick={onClose}
            className={`${iconButton} ${
              slideOver ? "inline-flex" : "hidden max-[1099px]:inline-flex"
            }`}
          >
            <XIcon className="h-4 w-4" />
          </button>
          <div>
          {menuOptions.length > 0 ? (
          <Menu
            buttonLabel={`More options for ${task.title}`}
            buttonTitle="More options"
            buttonClassName={iconButton}
            align="end"
            panelClassName="w-40"
            button={<MoreHorizontalIcon className="h-4 w-4" />}
            options={menuOptions}
          />
          ) : null}
          </div>
        </div>
      </div>
      <h2 className="mt-[5px] mb-3 font-display text-[15px] leading-[1.35] font-semibold tracking-tight text-tx1">
        {task.title}
      </h2>
      {/* E28.1: markdown preview - plain-text descriptions render exactly
          as before (p.whitespace-pre-line, same scale). */}
      {task.description ? (
        <MarkdownText text={task.description} />
      ) : (
        <p className="text-[12px] leading-[1.45] text-tx4">No description yet.</p>
      )}

      <div className="mt-3.5 border-t border-hairline pt-1.5">
        <PropertyRow label="Status">
          <StatusIcon status={task.status} className="h-4 w-4" />
          {STATUS_META[task.status].label}
        </PropertyRow>
        {/* Time in status (E14.2): server-owned statusChangedAt, display-only. */}
        <PropertyRow label="Time in status">
          <span
            title={`In ${STATUS_META[task.status].label} since ${formatTimestamp(task.statusChangedAt)}`}
            className="font-mono tabular-nums"
          >
            {formatDurationSince(task.statusChangedAt)}
          </span>
        </PropertyRow>
        <PropertyRow label="Priority">
          <PriorityIcon priority={task.priority} className="h-4 w-4" />
          {PRIORITY_META[task.priority].label}
        </PropertyRow>
        <PropertyRow label="Assignee">
          {member ? (
            <>
              <Avatar name={member.name} size="sm" />
              <span className="truncate">{member.name}</span>
            </>
          ) : (
            <span className="text-tx4">Unassigned</span>
          )}
        </PropertyRow>
        <PropertyRow label="Due date">
          <span className="tabular-nums">{formatDueDate(task.dueDate)}</span>
        </PropertyRow>
        <PropertyRow label="Project">
          {project ? (
            <span className="truncate">{project.name}</span>
          ) : (
            <span className="text-tx4">—</span>
          )}
        </PropertyRow>
        <PropertyRow label="Story">
          {story ? (
            <span className="truncate">{story.name}</span>
          ) : (
            <span className="text-tx4">—</span>
          )}
        </PropertyRow>
        <div className="flex items-center justify-between gap-2.5 py-2">
          <span className="shrink-0 text-[11px] text-tx3">Labels</span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1">
            {assignedLabels.slice(0, 2).map((label) => (
              <LabelChip key={label.id} label={label} />
            ))}
            {assignedLabels.length > 2 ? (
              <span
                title={assignedLabels.slice(2).map((label) => label.name).join(", ")}
                className="text-[10px] tabular-nums text-tx3"
              >
                +{assignedLabels.length - 2}
              </span>
            ) : null}
            {/* E39.7 §6: assigning labels is a task write, so the picker is a
                control only on a task this session may edit (a Developer on
                someone else's task - and on any Unassigned task, which is
                Manager-only - sees the chips read-only). Label-ENTITY
                deletion is Manager-only even where the picker renders. */}
            {editable ? (
              <LabelPicker
                ghost
                labels={labels}
                assignedIds={task.labelIds}
                canDelete={caps.deleteLabel}
                onToggle={(labelId) =>
                  onTaskLabelChange(
                    task.id,
                    task.labelIds.includes(labelId)
                      ? task.labelIds.filter((id) => id !== labelId)
                      : [...task.labelIds, labelId],
                  )
                }
                onCreate={onCreateLabel}
                onDelete={onDeleteLabel}
                ariaLabel="Edit labels"
              />
            ) : null}
          </div>
        </div>
        <PropertyRow label="Created" muted>
          {formatDueDate(task.createdAt.slice(0, 10))}
        </PropertyRow>
      </div>
      {prerequisites.length > 0 ? (
        <section>
          <SectionLabel>Prerequisites</SectionLabel>
          <ul className="flex flex-col">
            {prerequisites.map((dep) => (
              <li key={dep.id}>
                <button
                  type="button"
                  onClick={() => onOpenTask(dep)}
                  className="flex w-full items-center gap-2 rounded-md px-1.5 py-[5px] text-left hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <StatusIcon status={dep.status} className="h-3.5 w-3.5" />
                  <span className="shrink-0 text-[11px] tabular-nums text-tx3">
                    {displayKey(dep.id, "BB")}
                  </span>
                  <span className="min-w-0 truncate text-[12px] text-tx2">{dep.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* E23.2: Blocks - identical layout to Prerequisites, directly below it.
          Clicking a row swaps the panel selection to the dependent task. */}
      {blockedBy.length > 0 ? (
        <section>
          <SectionLabel>Blocks</SectionLabel>
          <ul className="flex flex-col">
            {blockedBy.map((dep) => (
              <li key={dep.id}>
                <button
                  type="button"
                  onClick={() => onOpenTask(dep)}
                  className="flex w-full items-center gap-2 rounded-md px-1.5 py-[5px] text-left hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <StatusIcon status={dep.status} className="h-3.5 w-3.5" />
                  <span className="shrink-0 text-[11px] tabular-nums text-tx3">
                    {displayKey(dep.id, "BB")}
                  </span>
                  <span className="min-w-0 truncate text-[12px] text-tx2">{dep.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {subTasks.length > 0 ? (
        <section>
          <div className="mt-[18px] mb-1.5 flex items-center justify-between">
            <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.075em] text-tx4">
              Sub-tasks
            </h3>
            <span className="text-[10px] tabular-nums text-tx3">
              {doneSubTasks}/{subTasks.length}
            </span>
          </div>
          <div
            className="mb-2 h-1.5 overflow-hidden rounded-full bg-hairline"
            role="progressbar"
            aria-label="Sub-task progress"
            aria-valuenow={subTaskPercent}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`h-full rounded-full transition-[width] duration-200 ${
                doneSubTasks === subTasks.length ? "bg-status-done" : "bg-accent"
              }`}
              style={{ width: `${subTaskPercent}%` }}
            />
          </div>
          <ul className="flex flex-col">
            {subTasks.map((sub) => (
              <li key={sub.id}>
                <button
                  type="button"
                  onClick={() => onOpenTask(sub)}
                  className="flex w-full items-center gap-2 rounded-md px-1.5 py-[5px] text-left hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <StatusIcon status={sub.status} className="h-3.5 w-3.5" />
                  <span className="shrink-0 text-[11px] tabular-nums text-tx3">
                    {displayKey(sub.id, "BB")}
                  </span>
                  <span
                    className={`min-w-0 truncate text-[12px] ${
                      sub.status === "done" ? "text-tx4 line-through" : "text-tx2"
                    }`}
                  >
                    {sub.title}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="mt-[18px]">
        <TaskComments
          members={members}
          comments={comments}
          reactions={reactions}
          onPost={(body, authorId) => onPostComment(task.id, body, authorId)}
          onToggleReaction={onToggleReaction}
          onDeleteComment={onDeleteComment}
        />
      </section>

      {taskActivity.length > 0 ? (
        <section>
          <SectionLabel>Activity</SectionLabel>
          <ul className="flex flex-col">
            {taskActivity.map((event) => (
              <li
                key={event.id}
                className="flex items-center gap-2 py-[5px] text-[11px] leading-[1.45] text-tx2"
              >
                <ActivityDot type={event.type} />
                <span className="min-w-0 flex-1 truncate" title={event.message}>
                  {event.message}
                </span>
                <span className="shrink-0 font-mono tabular-nums text-tx4">
                  {relativeTime(event.timestamp)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}