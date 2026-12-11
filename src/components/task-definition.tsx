"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { displayKey } from "@/lib/ids";
import {
  hasUnfulfilledTestMetrics,
  isTechnicalTask,
  validateTaskDraft,
  type TaskFieldErrors,
} from "@/lib/tasks";
import {
  buttonGhost,
  buttonPrimary,
  errorTextClass,
  fieldClass,
  fieldInvalidClass,
  iconButton,
} from "@/lib/styles";
import { useCapabilities } from "@/lib/use-capabilities";
import type {
  CommentReaction,
  Label,
  Member,
  Project,
  ReactionEmoji,
  Story,
  Task,
  TaskComment,
  TaskInput,
  TaskPriority,
  TaskStatus,
} from "@/lib/types";
import { LabelPicker } from "./label-picker";
import { Menu, type MenuOption } from "./menu";
import { TaskComments } from "./task-comments";
import { ChevronDownIcon, ChevronLeftIcon, PlusIcon, XIcon } from "./icons";
import { PRIORITY_META, PRIORITY_ORDER, PriorityIcon } from "./priority-icon";
import { STATUS_META, STATUS_ORDER, StatusIcon } from "./status-icon";

/** Values pre-filled into a newly created task (e.g. from a project drill-down
 *  or the board's per-column "+" button). Consumed by the quick-create modal
 *  (E11.3); the definition page is edit-only. */
export interface TaskDefinitionPrefill {
  /** Required links (wire v1.2); the page never clears them. */
  projectId?: string;
  storyId?: string;
  assigneeId?: string | null;
  status?: TaskStatus;
}

/** Which task surface is open (edit-only since E11.3). Owned by the shell
 *  (dashboard.tsx); moved here from overlay-layer.tsx in E6.1, where the
 *  task surface no longer lives. */
export interface TaskFormState {
  open: boolean;
  task: Task | null;
  prefill: TaskDefinitionPrefill;
}

interface TaskDefinitionProps {
  /** The task being edited (the page is edit-only since E11.3). */
  task: Task;
  /** All projects, used for the optional project assignment. */
  projects: Project[];
  /** All members; every task must be assigned one. */
  members: Member[];
  /** All stories, used for the optional story grouping. */
  stories: Story[];
  /** All tasks, used to offer valid dependency checkboxes. */
  tasks: Task[];
  /** Workspace labels (wire v1.1) for the picker. */
  labels: Label[];
  /** Create-on-the-fly; resolves to the new label id (null on failure/dup). */
  onCreateLabel: (name: string, color: string) => Promise<string | null>;
  /** Delete a label entity (unlinks every task; also clears it from the draft). */
  onDeleteLabel: (label: Label) => void;
  /** Discussion (E15.2): this task's comments + their reactions (live). */
  comments: TaskComment[];
  reactions: CommentReaction[];
  onPostComment: (taskId: string, body: string, authorId: string) => void;
  onToggleReaction: (commentId: string, authorId: string, emoji: ReactionEmoji) => void;
  onDeleteComment: (commentId: string) => void;
  /**
   * Auto-save seam (E11.3): the page registers a commit function that saves
   * the pending draft when it is valid. The shell invokes it when a
   * left-nav item is clicked while the page is open, then closes the page -
   * navigation is always allowed, valid edits are never lost.
   */
  autoSaveRef?: { current: (() => void) | null };
  /** E23.2: Blocks row click - navigate the page to that task's edit view.
   *  The page auto-saves dirty VALID edits before calling this and refuses
   *  (showing the existing inline errors) when dirty invalid. */
  onEditTask: (task: Task) => void;
  /**
   * Create a sub-task under the page's task (E13.2). The page is edit-only,
   * so sub-tasks are added from here (the quick-create modal has none -
   * children only exist once the parent does).
   */
  onAddSubTask: (
    parent: Task,
    input: { title: string; assigneeId: string | null; priority: TaskPriority },
  ) => void;
  onClose: () => void;
  onSave: (input: TaskInput) => void;
}

/** Quiet left-aligned property label (menu rows use a span so the trigger's
 *  aria-label stays the sole accessible name for its control). */
const propLabelClass = "w-24 shrink-0 text-[11px] text-tx3";

/**
 * The task definition page (E11.1, modern new-issue pattern; E11.3 edit-only):
 * rendered inside the app shell - the sidebar and topbar stay visible and the
 * page spans the main content region, so its center/right frames align with
 * the other views. Create now opens the quick-create modal instead; this
 * page is the landing surface for the edit entry points (row "Edit task: …",
 * context-panel menu, board card edit). The field set, validation, and every
 * pinned string are preserved verbatim (shared lib validateTaskDraft); the
 * status and priority controls are click-to-edit menus (a blocked Done is a
 * disabled menu item with an inline reason).
 *
 * Keyboard: Esc closes the page (an open menu owns Escape first), ⌘/Ctrl+↵
 * submits. role=dialog keeps the app's Escape/focus conventions working -
 * the tasks-view capture guard yields to it, and e2e #12 scopes to it.
 */
export function TaskDefinition({
  task,
  projects,
  members,
  stories,
  tasks,
  labels,
  onCreateLabel,
  onDeleteLabel,
  comments,
  reactions,
  onPostComment,
  onToggleReaction,
  onDeleteComment,
  onAddSubTask,
  autoSaveRef,
  onEditTask,
  onClose,
  onSave,
}: TaskDefinitionProps) {
  const assigneeFieldId = useId();
  const dueDateId = useId();
  const estimateFieldId = useId();
  const projectFieldId = useId();
  const storyFieldId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [priority, setPriority] = useState<TaskPriority>(task.priority);
  const [dueDate, setDueDate] = useState(task.dueDate);
  // E35.1: string form keeps the number input editable (same pattern as the
  // member form's capacity field); the timeline's hollow bar scales from it.
  const [estimate, setEstimate] = useState(String(task.estimatedEffortHours));
  const [projectId, setProjectId] = useState<string>(task.projectId);
  const [assigneeId, setAssigneeId] = useState<string | null>(task.assigneeId);
  const [storyId, setStoryId] = useState<string>(task.storyId);
  const [dependsOn, setDependsOn] = useState<string[]>(task.dependsOn);
  const [labelIds, setLabelIds] = useState<string[]>(task.labelIds);
  const [errors, setErrors] = useState<TaskFieldErrors>({});
  // E39.7 §6: label-ENTITY deletion is Manager-only. The page itself is only
  // reachable for a task this session may edit (the shell guards the entry
  // points), so the rest of the form needs no per-field gating.
  const caps = useCapabilities();

  // Sub-task quick-add (E13.2): defaults follow the parent (member +
  // priority); the created child inherits project/story/due server-side.
  const [subTaskTitle, setSubTaskTitle] = useState("");
  const [subTaskAssigneeId, setSubTaskAssigneeId] = useState<string | null>(task.assigneeId);
  const [subTaskPriority, setSubTaskPriority] = useState<TaskPriority>(task.priority);
  const [subTaskError, setSubTaskError] = useState<string | null>(null);
  const subTasks = useMemo(
    () => tasks.filter((item) => item.parentId === task.id),
    [tasks, task.id],
  );

  // Auto-save (E11.3): track dirtiness against the mounted values and
  // register a commit function the shell invokes when a left-nav item is
  // clicked while the page is open - valid pending edits are saved, then the
  // page closes and navigation proceeds (it always proceeds; invalid drafts
  // close without a save).
  //
  // Dirtiness is a VALUE comparison, not a run count: React 19 dev re-invokes
  // effect setup (compiler correctness prep), so a "skip first run" ref would
  // mark an untouched page dirty (the second mount-effect run would read as a
  // change) and a clean page would auto-save on navigation.
  const dirtyRef = useRef(false);
  const baselineRef = useRef<string | null>(null);
  const signature = [
    title,
    description,
    status,
    priority,
    dueDate,
    estimate,
    projectId ?? "",
    assigneeId ?? "",
    storyId ?? "",
    dependsOn.join(","),
    labelIds.join(","),
  ].join("|");
  useEffect(() => {
    if (baselineRef.current === null) {
      baselineRef.current = signature;
      return;
    }
    if (signature !== baselineRef.current) dirtyRef.current = true;
  }, [signature]);

  const latestCommitRef = useRef<() => void>(() => {});
  useEffect(() => {
    // Kept in an effect (not render) so the closure always reflects the
    // latest state when the shell invokes the auto-save seam.
    latestCommitRef.current = () => {
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      const input: TaskInput = {
        title: title.trim(),
        description: description.trim(),
        status,
        priority,
        dueDate,
        estimatedEffortHours: Number(estimate),
        projectId,
        assigneeId: assigneeId ?? null,
        storyId,
        dependsOn,
        labelIds,
      };
      const nextErrors = validateTaskDraft(input, { task, stories, tasks });
      if (Object.keys(nextErrors).length > 0) return;
      onSave(input);
    };
  }, [
    title,
    description,
    status,
    priority,
    dueDate,
    estimate,
    projectId,
    assigneeId,
    storyId,
    dependsOn,
    labelIds,
    task,
    stories,
    tasks,
    onSave,
  ]);
  useEffect(() => {
    if (!autoSaveRef) return;
    autoSaveRef.current = () => latestCommitRef.current();
    return () => {
      autoSaveRef.current = null;
    };
  }, [autoSaveRef]);

  // The definition page is the only place status can change, so it enforces
  // the rules that block a task from being marked Done: an unfinished
  // prerequisite, or - for technical tasks - a Test coverage section that
  // still carries the placeholder instead of the actual metrics (AGENTS.md).
  const blockedByPrereqs = dependsOn.some((depId) => {
    const dep = tasks.find((item) => item.id === depId);
    return dep !== undefined && dep.status !== "done";
  });
  const technical = isTechnicalTask(storyId, stories);
  const metricsPending = technical && hasUnfulfilledTestMetrics(description);
  const doneBlocked = blockedByPrereqs || metricsPending;

  const statusOptions: MenuOption[] = useMemo(
    () =>
      STATUS_ORDER.map((value) => {
        const blocked = value === "done" && doneBlocked;
        return {
          label: STATUS_META[value].label,
          icon: <StatusIcon status={value} className="h-3.5 w-3.5" />,
          checked: status === value,
          disabled: blocked,
          disabledReason: blocked
            ? blockedByPrereqs
              ? "Waiting on prerequisites"
              : "Record test metrics"
            : undefined,
          onSelect: () => setStatus(value),
        };
      }),
    [status, doneBlocked, blockedByPrereqs],
  );

  const priorityOptions: MenuOption[] = useMemo(
    () =>
      PRIORITY_ORDER.map((value) => ({
        label: PRIORITY_META[value].label,
        icon: <PriorityIcon priority={value} className="h-3.5 w-3.5" />,
        checked: priority === value,
        onSelect: () => setPriority(value),
      })),
    [priority],
  );

  // Sub-task quick-add menu options (E13.2): assignee defaults to the
  // parent's member; priority defaults to the parent's.
  const subTaskAssigneeOptions: MenuOption[] = useMemo(
    () =>
      members.map((member) => ({
        label: member.name,
        checked: subTaskAssigneeId === member.id,
        onSelect: () => setSubTaskAssigneeId(member.id),
      })),
    [members, subTaskAssigneeId],
  );

  const subTaskPriorityOptions: MenuOption[] = useMemo(
    () =>
      PRIORITY_ORDER.map((value) => ({
        label: PRIORITY_META[value].label,
        icon: <PriorityIcon priority={value} className="h-3.5 w-3.5" />,
        checked: subTaskPriority === value,
        onSelect: () => setSubTaskPriority(value),
      })),
    [subTaskPriority],
  );

  // The page is edit-only: the task itself is excluded from its own
  // prerequisite candidates (self-dependency is rejected in validate()).
  // Open tasks first (soonest due first), then done - a dependency on a done
  // task can never block, so done candidates are the least useful.
  const dependencyCandidates = useMemo(() => {
    const pool = tasks.filter((item) => item.id !== task.id);
    return [...pool].sort((a, b) => {
      const rank = (t: Task) => (t.status === "done" ? 1 : 0);
      const byRank = rank(a) - rank(b);
      return byRank !== 0 ? byRank : a.dueDate.localeCompare(b.dueDate);
    });
  }, [tasks, task]);

  // The selected prerequisites resolved to task objects - the sidebar
  // renders values (status icon, key, title, remove), not a checkbox form.
  const selectedPrerequisites = useMemo(
    () =>
      dependsOn
        .map((id) => tasks.find((item) => item.id === id))
        .filter((item): item is Task => Boolean(item)),
    [dependsOn, tasks],
  );

  // E23.2: the reverse of Prerequisites - tasks that cannot start until this
  // one is done (their depends_on; same source of truth, no new data).
  const blockedBy = useMemo(
    () => tasks.filter((item) => item.dependsOn.includes(task.id)),
    [tasks, task.id],
  );
  // Blocks rows are READ-ONLY (removing one edits the OTHER task's depends_on):
  // clicking navigates the page to that task's edit view. Dirty valid edits
  // auto-save first (the E11.3 seam); dirty invalid edits refuse with the
  // existing inline errors (D-E22).
  const navigateToBlockedTask = (target: Task) => {
    if (dirtyRef.current) {
      const input: TaskInput = {
        title: title.trim(),
        description: description.trim(),
        status,
        priority,
        dueDate,
        estimatedEffortHours: Number(estimate),
        projectId,
        assigneeId: assigneeId ?? null,
        storyId,
        dependsOn,
        labelIds,
      };
      const nextErrors = validateTaskDraft(input, { task, stories, tasks });
      if (Object.keys(nextErrors).length > 0) {
        setErrors(nextErrors);
        return;
      }
      latestCommitRef.current();
    }
    onEditTask(target);
  };


  // Esc closes the page unless a menu owns the key: the Menu registers its
  // document-capture Esc handler when it opens, and this window-capture
  // guard runs first - so a present [role=menu] is genuinely open and
  // closes itself; the next Escape reaches this handler.
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (document.querySelector('[role="menu"]')) return;
      onClose();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // ⌘/Ctrl+↵ submits from anywhere on the page.
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        formRef.current?.requestSubmit();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The page takes over the app surface: focus the title on mount and keep
  // Tab cycling inside the page.
  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  function trapTab(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Tab") return;
    const root = pageRef.current;
    if (!root) return;
    const focusables = Array.from(
      root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function toggleDependency(id: string) {
    setDependsOn((current) =>
      current.includes(id) ? current.filter((dep) => dep !== id) : [...current, id],
    );
  }


  function validate(): TaskFieldErrors {
    // Shared with the quick-create modal (E11.3): one validation path, the
    // same pinned error strings on both surfaces.
    return validateTaskDraft(
      {
        title,
        description,
        status,
        priority,
        dueDate,
        estimatedEffortHours: Number(estimate),
        projectId,
        assigneeId: assigneeId ?? null,
        storyId,
        dependsOn,
        labelIds,
      },
      { task, stories, tasks },
    );
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    onSave({
      title: title.trim(),
      description: description.trim(),
      status,
      priority,
      dueDate,
      estimatedEffortHours: Number(estimate),
      projectId,
      assigneeId: assigneeId ?? null,
      storyId,
      dependsOn,
      labelIds,
    });
  }

  function toggleLabel(labelId: string) {
    setLabelIds((current) =>
      current.includes(labelId)
        ? current.filter((id) => id !== labelId)
        : [...current, labelId],
    );
  }

  function handleDeleteLabel(label: Label) {
    // The entity delete cascades the task links server-side; clear it from
    // the draft too so a later save never re-attaches a deleted label.
    setLabelIds((current) => current.filter((id) => id !== label.id));
    onDeleteLabel(label);
  }

  function handleAddSubTask() {
    const nextTitle = subTaskTitle.trim();
    if (nextTitle === "") {
      setSubTaskError("Sub-tasks need a title.");
      return;
    }
    // The assignee is OPTIONAL (wire v1.4, D5): the parent's assignee is the
    // default, and Unassigned (null) is a first-class state - no guard.
    onAddSubTask(task, {
      title: nextTitle,
      assigneeId: subTaskAssigneeId ?? task.assigneeId,
      priority: subTaskPriority,
    });
    setSubTaskTitle("");
    setSubTaskError(null);
  }

  const menuValueClass =
    "flex w-full items-center justify-between gap-2 rounded-md border border-hairline bg-surface px-2.5 py-1.5 text-left text-[12px] text-tx1 transition-colors hover:bg-surface-hover";

  return (
    <div
      ref={pageRef}
      className="absolute inset-0 z-20 flex flex-col bg-bg"
      role="dialog"
      aria-labelledby="task-definition-heading"
    >
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        onKeyDown={trapTab}
        noValidate
        className="flex min-h-0 flex-1 flex-col"
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-hairline px-4 sm:px-6">
          <button type="button" className={iconButton} onClick={onClose} aria-label="Back" title="Back">
            <ChevronLeftIcon className="h-4 w-4" />
          </button>
          <h2
            id="task-definition-heading"
            className="truncate text-[13px] font-medium tracking-tight text-tx1"
          >
            {displayKey(task.id, "BB")} · Edit
          </h2>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" className={buttonGhost} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className={buttonPrimary}>
              Save changes
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex min-h-full w-full flex-col lg:flex-row">
            <div className="min-w-0 flex-1 px-4 pb-10 pt-6 sm:px-6 lg:px-10 lg:pt-10">
              <input
                ref={titleRef}
                type="text"
                aria-label="Title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Task title"
                autoComplete="off"
                aria-invalid={errors.title ? true : undefined}
                className={`w-full border-0 bg-transparent p-0 font-display text-[22px] font-semibold leading-7 tracking-tight text-tx1 outline-none placeholder:text-tx4 ${
                  errors.title
                    ? "underline decoration-danger/60 decoration-2 underline-offset-4"
                    : ""
                }`}
              />
              {errors.title ? (
                <p className={`mt-2 ${errorTextClass}`}>{errors.title}</p>
              ) : null}

              <textarea
                aria-label="Description"
                rows={18}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Add a description…"
                aria-invalid={errors.description ? true : undefined}
                className={`mt-5 min-h-[420px] w-full resize-y border-0 bg-transparent text-[13px] leading-[1.6] text-tx1 outline-none placeholder:text-tx4 ${
                  errors.description
                    ? "underline decoration-danger/60 decoration-2 underline-offset-4"
                    : ""
                }`}
              />
              {errors.description ? (
                <p className={`mt-1.5 ${errorTextClass}`}>{errors.description}</p>
              ) : null}

              <section className="mt-8">
                <h3 className="text-[12px] font-medium text-tx1">Sub-tasks</h3>
                <p className="mt-1 text-[11px] text-tx3">
                  Sub-tasks are tracked as their own tasks and roll up to this one&apos;s progress.
                </p>
                {subTasks.length > 0 ? (
                  <ul className="mt-3 divide-y divide-hairline rounded-lg border border-hairline">
                    {subTasks.map((sub) => (
                      <li key={sub.id} className="flex items-center gap-2.5 px-3 py-2">
                        <StatusIcon status={sub.status} className="h-3.5 w-3.5 shrink-0" />
                        <span className="shrink-0 text-[11px] tabular-nums text-tx3">
                          {displayKey(sub.id, "BB")}
                        </span>
                        <span
                          className={`min-w-0 truncate text-[12px] ${
                            sub.status === "done" ? "text-tx3 line-through" : "text-tx1"
                          }`}
                        >
                          {sub.title}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-3 rounded-lg border border-dashed border-hairline-strong bg-surface/40 p-3">
                  <div className="flex flex-col gap-2.5">
                    <input
                      type="text"
                      aria-label="Sub-task title"
                      value={subTaskTitle}
                      onChange={(event) => {
                        setSubTaskTitle(event.target.value);
                        if (subTaskError !== null) setSubTaskError(null);
                      }}
                      placeholder="Add a sub-task…"
                      autoComplete="off"
                      className={`w-full border-0 bg-transparent text-[12px] text-tx1 outline-none placeholder:text-tx4 ${
                        subTaskError
                          ? "underline decoration-danger/60 decoration-2 underline-offset-4"
                          : ""
                      }`}
                    />
                    <div className="flex flex-wrap items-center gap-2.5">
                      <div className="w-40 min-w-0">
                        <Menu
                          buttonLabel="Sub-task assignee"
                          buttonClassName={menuValueClass}
                          panelClassName="w-44"
                          options={subTaskAssigneeOptions}
                          button={
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-tx2">
                              <span className="truncate">
                                {members.find((member) => member.id === subTaskAssigneeId)?.name ??
                                  "Assignee"}
                              </span>
                            </span>
                          }
                        />
                      </div>
                      <div className="w-32 min-w-0">
                        <Menu
                          buttonLabel="Sub-task priority"
                          buttonClassName={menuValueClass}
                          panelClassName="w-36"
                          options={subTaskPriorityOptions}
                          button={
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-tx2">
                              <PriorityIcon
                                priority={subTaskPriority}
                                className="h-3.5 w-3.5 shrink-0"
                              />
                              <span className="truncate">
                                {PRIORITY_META[subTaskPriority].label}
                              </span>
                            </span>
                          }
                        />
                      </div>
                      <div className="ml-auto flex items-center gap-2">
                        <button
                          type="button"
                          className={buttonGhost}
                          onClick={() => {
                            setSubTaskTitle("");
                            setSubTaskError(null);
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className={buttonPrimary}
                          onClick={handleAddSubTask}
                        >
                          Add sub-task
                        </button>
                      </div>
                    </div>
                    {subTaskError ? (
                      <p className={errorTextClass}>{subTaskError}</p>
                    ) : null}
                  </div>
                </div>
              </section>

              {/* Discussion (E15.2): live comments on the task being edited -
                  the page is edit-only, so a task always exists by the time
                  the page opens. E39.7: the composer posts as the SIGNED-IN
                  member (TaskComments derives the author from the auth slice),
                  not as the draft's assignee. Placed after sub-tasks (modern
                  mock order: title, description, sub-issues, activity, comment
                  box). */}
              <div className="mt-8">
                <TaskComments
                  members={members}
                  comments={comments}
                  reactions={reactions}
                  onPost={(body, authorId) => onPostComment(task.id, body, authorId)}
                  onToggleReaction={onToggleReaction}
                  onDeleteComment={onDeleteComment}
                />
              </div>
            </div>

            <div className="w-full shrink-0 border-t border-hairline px-4 py-6 sm:px-6 lg:w-[420px] lg:border-l lg:border-t-0 lg:px-5 lg:pt-10">
              <p className="text-[10px] font-medium text-tx3">Properties</p>
              <div className="mt-4 space-y-4">
                <div className="flex items-center gap-3">
                  <span className={propLabelClass}>Status</span>
                  <div className="min-w-0 flex-1">
                    <Menu
                      buttonLabel="Status"
                      buttonClassName="w-full"
                      panelClassName="w-52"
                      options={statusOptions}
                      button={
                        <span className={menuValueClass}>
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <StatusIcon status={status} className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">{STATUS_META[status].label}</span>
                          </span>
                          <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-tx3" />
                        </span>
                      }
                    />
                    {metricsPending ? (
                      <p className="mt-1.5 text-[11px] text-warning">
                        Record the actual test metrics in the Test coverage section before
                        marking this technical task Done.
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span className={propLabelClass}>Priority</span>
                  <div className="min-w-0 flex-1">
                    <Menu
                      buttonLabel="Priority"
                      buttonClassName="w-full"
                      panelClassName="w-52"
                      options={priorityOptions}
                      button={
                        <span className={menuValueClass}>
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <PriorityIcon priority={priority} className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">
                              {PRIORITY_META[priority].label}
                            </span>
                          </span>
                          <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-tx3" />
                        </span>
                      }
                    />
                  </div>
                </div>


                <div className="flex items-center gap-3">
                  <span className={propLabelClass}>Labels</span>
                  <div className="min-w-0 flex-1">
                    <LabelPicker
                      className="w-full"
                      labels={labels}
                      assignedIds={labelIds}
                      canDelete={caps.deleteLabel}
                      onToggle={toggleLabel}
                      onCreate={onCreateLabel}
                      onDelete={handleDeleteLabel}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <label htmlFor={assigneeFieldId} className={propLabelClass}>
                    Assignee
                  </label>
                  <div className="min-w-0 flex-1">
                    {members.length === 0 ? (
                      <p className="rounded-md border border-hairline bg-surface px-3 py-2 text-[11px] text-tx2">
                        No members yet. Add one under People, then come back to assign it.
                      </p>
                    ) : (
                      <select
                        id={assigneeFieldId}
                        value={assigneeId ?? ""}
                        onChange={(event) => setAssigneeId(event.target.value || null)}
                        className={`${fieldClass} w-full`}
                      >
                        <option value="">Unassigned</option>
                        {members.map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <label htmlFor={dueDateId} className={propLabelClass}>
                    Due date <span className="text-danger" aria-hidden="true">*</span>
                  </label>
                  <div className="min-w-0 flex-1">
                    <input
                      id={dueDateId}
                      type="date"
                      value={dueDate}
                      onChange={(event) => setDueDate(event.target.value)}
                      className={`${fieldClass} w-full ${errors.dueDate ? fieldInvalidClass : ""}`}
                      aria-invalid={errors.dueDate ? true : undefined}
                    />
                    {errors.dueDate ? (
                      <p className={`mt-1.5 ${errorTextClass}`}>{errors.dueDate}</p>
                    ) : null}
                  </div>
                </div>

                {/* E35.1: the planning estimate - the timeline's hollow bar
                    length scales from it (hours / the member's capacity).
                    Validated by the shared validateTaskDraft (the same
                    pinned error string as quick-create). */}
                <div className="flex items-center gap-3">
                  <label htmlFor={estimateFieldId} className={propLabelClass}>
                    Estimate
                  </label>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <input
                        id={estimateFieldId}
                        type="number"
                        aria-label="Estimated effort in hours"
                        min={0.5}
                        step={0.5}
                        value={estimate}
                        onChange={(event) => setEstimate(event.target.value)}
                        className={`${fieldClass} w-full ${errors.estimatedEffortHours ? fieldInvalidClass : ""}`}
                        aria-invalid={errors.estimatedEffortHours ? true : undefined}
                      />
                      <span className="shrink-0 text-[11px] text-tx3">h</span>
                    </div>
                    {errors.estimatedEffortHours ? (
                      <p className={`mt-1.5 ${errorTextClass}`}>
                        {errors.estimatedEffortHours}
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <label htmlFor={projectFieldId} className={propLabelClass}>
                    Project
                  </label>
                  <div className="min-w-0 flex-1">
                    <select
                      id={projectFieldId}
                      value={projectId}
                      onChange={(event) => setProjectId(event.target.value)}
                      className={`${fieldClass} w-full`}
                    >
                      {projects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <label htmlFor={storyFieldId} className={propLabelClass}>
                    Story
                  </label>
                  <div className="min-w-0 flex-1">
                    <select
                      id={storyFieldId}
                      value={storyId}
                      onChange={(event) => setStoryId(event.target.value)}
                      className={`${fieldClass} w-full`}
                    >
                      {stories.map((story) => (
                        <option key={story.id} value={story.id}>
                          {story.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Prerequisites live in the right sidebar (modern task mock:
                  properties + relationships on the right, content on the
                  left). The modern pattern for relationship rows: the selected
                  values render as compact rows (status icon, key, title,
                  remove), and "Add prerequisite" opens a keep-open picker of
                  the remaining candidates - the sidebar shows values, not a
                  checkbox form. Same draft state, validation, and
                  Done-block rule as before the move. */}
              {/* min-w-0: fieldset's UA default min-width is min-content, so
                  the nowrap (truncate) title row would push the fieldset past
                  the 320px sidebar and clip the legend/helper at the viewport
                  edge without it. */}
              <fieldset className="mt-8 min-w-0 border-t border-hairline pt-5">
                <legend className="text-[12px] font-medium text-tx1">
                  Prerequisites{" "}
                  <span className="tabular-nums text-tx3">({dependsOn.length})</span>
                </legend>
                <p className="mt-1 text-[11px] text-tx3">
                  This task cannot be marked Done until every selected prerequisite is Done.
                </p>
                {selectedPrerequisites.length > 0 ? (
                  <ul className="mt-3 space-y-0.5">
                    {selectedPrerequisites.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-surface-hover/60"
                      >
                        <StatusIcon status={item.status} className="h-4 w-4 shrink-0" />
                        <span className="shrink-0 text-[10px] tabular-nums text-tx3">
                          {displayKey(item.id, "BB")}
                        </span>
                        <span
                          className="min-w-0 flex-1 truncate text-[12px] text-tx1"
                          title={item.title}
                        >
                          {item.title}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove prerequisite: ${item.title}`}
                          title="Remove prerequisite"
                          className={`${iconButton} shrink-0`}
                          onClick={() => toggleDependency(item.id)}
                        >
                          <XIcon className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {dependencyCandidates.length > 0 ? (
                  <div className="mt-2">
                    <Menu
                      buttonLabel="Add prerequisite"
                      buttonClassName={`${buttonGhost} w-full`}
                      panelClassName="w-72"
                      button={
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-tx3">
                          <PlusIcon className="h-3.5 w-3.5 shrink-0" />
                          <span>Add prerequisite</span>
                        </span>
                      }
                      options={dependencyCandidates.map((item) => ({
                        label: item.title,
                        icon: (
                          <StatusIcon status={item.status} className="h-4 w-4 shrink-0" />
                        ),
                        detail: (
                          <span className="text-[10px] tabular-nums text-tx3">
                            {displayKey(item.id, "BB")}
                          </span>
                        ),
                        checked: dependsOn.includes(item.id),
                        keepOpen: true,
                        onSelect: () => toggleDependency(item.id),
                      }))}
                    />
                  </div>
                ) : selectedPrerequisites.length === 0 ? (
                  <p className="mt-3 text-[11px] text-tx3">No other tasks to depend on.</p>
                ) : null}
                {errors.dependsOn ? (
                  <p className={`mt-2 ${errorTextClass}`}>{errors.dependsOn}</p>
                ) : null}
              </fieldset>

              {/* E23.2: Blocks - the reverse of Prerequisites, identical
                  layout, directly below it. Rows are READ-ONLY (unblocking
                  edits the other task's depends_on) and navigate to that
                  task's edit view, auto-saving dirty valid edits first. */}
              <fieldset className="mt-8 min-w-0 border-t border-hairline pt-5">
                <legend className="text-[12px] font-medium text-tx1">
                  Blocks{" "}
                  <span className="tabular-nums text-tx3">({blockedBy.length})</span>
                </legend>
                <p className="mt-1 text-[11px] text-tx3">
                  Tasks that cannot start until this one is done.
                </p>
                {blockedBy.length > 0 ? (
                  <ul className="mt-3 space-y-0.5">
                    {blockedBy.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => navigateToBlockedTask(item)}
                          className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left hover:bg-surface-hover/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <StatusIcon status={item.status} className="h-4 w-4 shrink-0" />
                          <span className="shrink-0 text-[10px] tabular-nums text-tx3">
                            {displayKey(item.id, "BB")}
                          </span>
                          <span
                            className="min-w-0 flex-1 truncate text-[12px] text-tx1"
                            title={item.title}
                          >
                            {item.title}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 text-[11px] text-tx3">
                    No tasks are blocked by this task.
                  </p>
                )}
              </fieldset>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}

