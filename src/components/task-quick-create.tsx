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
import { buttonBrand, errorTextClass } from "@/lib/styles";
import { validateTaskDraft, type TaskFieldErrors } from "@/lib/tasks";
import { useCapabilities } from "@/lib/use-capabilities";
import type {
  Label,
  Member,
  Project,
  Story,
  Task,
  TaskInput,
  TaskPriority,
} from "@/lib/types";
import {
  ChevronDownIcon,
  FolderIcon,
  PlusIcon,
  TargetIcon,
  TeamIcon,
  XIcon,
} from "./icons";
import { LabelPicker } from "./label-picker";
import { Menu, type MenuOption } from "./menu";
import { Modal } from "./modal";
import { PRIORITY_META, PRIORITY_ORDER, PriorityIcon } from "./priority-icon";
import type { TaskDefinitionPrefill } from "./task-definition";

/** Property chip (guide §5: chips are 4px, not pills): quiet, dense, one action each. */
const pillClass =
  "flex h-8 shrink-0 items-center gap-1.5 rounded border border-hairline bg-surface px-3 text-[12px] font-medium text-tx1 transition-colors duration-150 hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";

const pillSelectClass =
  "h-8 shrink-0 appearance-none rounded border border-hairline bg-surface pl-8 pr-7 text-[12px] font-medium text-tx1 transition-colors duration-150 hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";

/** Sub-task row select: same chip, no icon slot (chevron only). */
const rowSelectClass =
  "h-8 w-32 shrink-0 appearance-none rounded border border-hairline bg-surface pl-3 pr-7 text-[12px] font-medium text-tx1 transition-colors duration-150 hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:w-40";

/** A sub-task draft row in the quick-create modal (E11.4). */
interface SubTaskDraft {
  key: number;
  title: string;
  assigneeId: string | null;
  priority: TaskPriority;
}

interface TaskQuickCreateProps {
  /** Values pre-filled into the new task (project/member/story/status - status is the board "+" column placement; never user-editable in the create modal). */
  prefill: TaskDefinitionPrefill;
  projects: Project[];
  members: Member[];
  stories: Story[];
  /** Workspace labels (wire v1.1) for the Labels chip. */
  labels: Label[];
  /** Create-on-the-fly from the Labels chip; resolves to the new label id. */
  onCreateLabel: (name: string, color: string) => Promise<string | null>;
  onDeleteLabel: (label: Label) => void;
  /** All tasks, for the shared draft validation. */
  tasks: Task[];
  onClose: () => void;
  /** Creates the parent task plus any sub-task drafts (E11.4). */
  onSave: (
    input: TaskInput,
    subTasks: { title: string; assigneeId: string; priority: TaskPriority }[],
  ) => void;
}

/**
 * Quick-create task modal (E11.3, modern "New issue" pattern): the New-task
 * entry points (sidebar, topbar, mobile header, board "+", the "n"
 * shortcut) open this compact surface - slim "New task" header, large title
 * input, description, and a chip row of the task's properties (Priority,
 * Assignee, Project, Story, Labels, Due date) - status is fixed to todo
 * (E36.3; the create surface no longer offers it). Enter in the title
 * (or ⌘/Ctrl+↵) creates; Esc and the backdrop close without saving.
 *
 * E11.4 adds sub-task definition to the same gesture: the "Add sub-task"
 * affordance appends compact rows (title + assignee + priority; defaults
 * follow the parent at row add, Enter appends, × removes) that are created
 * server-side after the parent. The full definition page is edit-only
 * (E11.3): prerequisites and the blocked-Done rule live there. Validation is
 * the shared lib validateTaskDraft, so both surfaces enforce identical rules
 * and identical pinned error strings.
 */
export function TaskQuickCreate({
  prefill,
  projects,
  members,
  stories,
  labels,
  onCreateLabel,
  onDeleteLabel,
  tasks,
  onClose,
  onSave,
}: TaskQuickCreateProps) {
  // E39.7 §6: label creation is open to both roles; label-ENTITY deletion is
  // Manager-only, so the picker's hover trash follows the role.
  const caps = useCapabilities();
  const assigneeFieldId = useId();
  const projectFieldId = useId();
  const storyFieldId = useId();
  const dueDateId = useId();
  const estimateId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const subTaskKeyRef = useRef(0);
  const subTaskTitleRefs = useRef(new Map<number, HTMLInputElement>());
  const pendingSubTaskFocus = useRef<number | null>(null);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  // E36.3: the create modal no longer shows or accepts a status. New tasks
  // are created as "todo" - or the column's status when the board "+" prefills
  // one (an explicit placement, not a user-set default; see buildTaskInput).
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [assigneeId, setAssigneeId] = useState<string | null>(prefill.assigneeId ?? null);
  // Required links (wire v1.2): context-aware defaults - the prefilled
  // values, else the default "Backlog" project/story (migration 0009),
  // else the first available. The pills keep a placeholder option so a
  // value can be re-chosen; clearing it blocks creation with an inline
  // error (the shared validateTaskDraft backstop).
  const [projectId, setProjectId] = useState<string>(
    prefill.projectId
    ?? projects.find((p) => p.id === "project-backlog")?.id
    ?? projects[0]?.id
    ?? ""
  );
  const [storyId, setStoryId] = useState<string>(
    prefill.storyId
    ?? stories.find((s) => s.id === "story-backlog")?.id
    ?? stories[0]?.id
    ?? ""
  );
  const [dueDate, setDueDate] = useState("");
  // Estimated effort in hours (wire v1.3): initialized at creation - the
  // default is one workday (8h), editable below.
  const [estimate, setEstimate] = useState("8");
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [subTaskRows, setSubTaskRows] = useState<SubTaskDraft[]>([]);
  const [subTaskError, setSubTaskError] = useState<string | null>(null);
  const [errors, setErrors] = useState<TaskFieldErrors>({});

  // Focus the title of a freshly appended sub-task row (E11.4).
  useEffect(() => {
    if (pendingSubTaskFocus.current === null) return;
    const key = pendingSubTaskFocus.current;
    pendingSubTaskFocus.current = null;
    subTaskTitleRefs.current.get(key)?.focus();
  }, [subTaskRows]);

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

  // Sub-task quick-add (E11.4): defaults follow the parent at row add time,
  // mirroring the definition page's sub-task quick-add.
  function addSubTaskRow() {
    subTaskKeyRef.current += 1;
    const key = subTaskKeyRef.current;
    setSubTaskRows((current) => [
      ...current,
      { key, title: "", assigneeId, priority },
    ]);
    setSubTaskError(null);
    pendingSubTaskFocus.current = key;
  }

  function updateSubTaskRow(
    key: number,
    patch: Partial<Omit<SubTaskDraft, "key">>,
  ) {
    setSubTaskRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
    if (subTaskError !== null) setSubTaskError(null);
  }

  function removeSubTaskRow(key: number) {
    setSubTaskRows((current) => current.filter((row) => row.key !== key));
  }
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

  // ⌘/Ctrl+↵ submits from anywhere in the dialog (Modal owns Esc/Tab).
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

  const subTaskPriorityOptions = (row: SubTaskDraft): MenuOption[] =>
    PRIORITY_ORDER.map((value) => ({
      label: PRIORITY_META[value].label,
      icon: <PriorityIcon priority={value} className="h-3.5 w-3.5" />,
      checked: row.priority === value,
      onSelect: () => updateSubTaskRow(row.key, { priority: value }),
    }));

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input: TaskInput = {
      title: title.trim(),
      description: description.trim(),
      status: prefill.status ?? "todo",
      priority,
      dueDate,
      projectId,
      assigneeId,
      storyId,
      dependsOn: [],
      labelIds,
      estimatedEffortHours: Number(estimate),
    };
    const nextErrors = validateTaskDraft(input, { task: null, stories, tasks });
    setErrors(nextErrors);
    // Sub-task drafts: a row is meaningful once its title is non-blank
    // (whitespace-only counts as typed-but-empty); fully untouched rows are
    // dropped so an accidental "Add sub-task" never blocks creation.
    const meaningful = subTaskRows.filter((row) => row.title !== "");
    let nextSubTaskError: string | null = null;
    for (const row of meaningful) {
      if (row.title.trim() === "") {
        nextSubTaskError = "Sub-tasks need a title.";
        break;
      }
      // The assignee is OPTIONAL (wire v1.4, D5): Unassigned sub-tasks are
      // valid - the old "Sub-tasks need an assignee." guard is gone.
    }
    setSubTaskError(nextSubTaskError);
    if (Object.keys(nextErrors).length > 0 || nextSubTaskError !== null) {
      // Keep the user in the field that first fails.
      if (nextErrors.title) titleRef.current?.focus();
      return;
    }
    onSave(
      input,
      meaningful.map((row) => ({
        title: row.title.trim(),
        assigneeId: row.assigneeId as string,
        priority: row.priority,
      })),
    );
  }

  function submitOnEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      formRef.current?.requestSubmit();
    }
  }
  return (
    <Modal
      title="New task"
      wide
      onClose={onClose}
      initialFocusRef={titleRef}
    >
      <form ref={formRef} onSubmit={handleSubmit} noValidate className="flex flex-col">
        <input
          ref={titleRef}
          type="text"
          aria-label="Title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={submitOnEnter}
          placeholder="Task title"
          autoComplete="off"
          aria-invalid={errors.title ? true : undefined}
          className="w-full border-0 bg-transparent p-0 text-lg font-semibold tracking-tight text-tx1 outline-none placeholder:text-tx4"
        />
        {errors.title ? (
          <p className={`mt-1.5 ${errorTextClass}`}>{errors.title}</p>
        ) : null}

        <textarea
          aria-label="Description"
          rows={3}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="Add a description…"
          aria-invalid={errors.description ? true : undefined}
          className="mt-4 w-full resize-y border-0 bg-transparent p-0 text-[12px] leading-6 text-tx1 outline-none placeholder:text-tx4"
        />
        {errors.description ? (
          <p className={`mt-1.5 ${errorTextClass}`}>{errors.description}</p>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          <Menu
            buttonLabel="Priority"
            buttonClassName={pillClass}
            panelClassName="w-44"
            options={priorityOptions}
            button={
              <span className="flex items-center gap-1.5">
                <PriorityIcon priority={priority} className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{PRIORITY_META[priority].label}</span>
              </span>
            }
          />
          <span className="relative inline-flex shrink-0">
            <select
              id={assigneeFieldId}
              aria-label="Assignee"
              value={assigneeId ?? ""}
              onChange={(event) => setAssigneeId(event.target.value || null)}
              className={pillSelectClass}
            >
              <option value="">Unassigned</option>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
            <TeamIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tx3" />
            <ChevronDownIcon className="pointer-events-none absolute right-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-tx4" />
          </span>
          <span className="relative inline-flex shrink-0">
            <select
              id={projectFieldId}
              aria-label="Project"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              aria-invalid={errors.projectId ? true : undefined}
              className={`${pillSelectClass} ${errors.projectId ? "border-danger/60" : ""}`}
            >
              <option value="">Project</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
            <FolderIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tx3" />
            <ChevronDownIcon className="pointer-events-none absolute right-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-tx4" />
          </span>
          <span className="relative inline-flex shrink-0">
            <select
              id={storyFieldId}
              aria-label="Story"
              value={storyId}
              onChange={(event) => setStoryId(event.target.value)}
              aria-invalid={errors.storyId ? true : undefined}
              className={`${pillSelectClass} ${errors.storyId ? "border-danger/60" : ""}`}
            >
              <option value="">Story</option>
              {stories.map((story) => (
                <option key={story.id} value={story.id}>
                  {story.name}
                </option>
              ))}
            </select>
            <TargetIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tx3" />
            <ChevronDownIcon className="pointer-events-none absolute right-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-tx4" />
          </span>
          <LabelPicker
            buttonClassName={pillClass}
            labels={labels}
            assignedIds={labelIds}
            canDelete={caps.deleteLabel}
            onToggle={toggleLabel}
            onCreate={onCreateLabel}
            onDelete={handleDeleteLabel}
          />
          <label
            htmlFor={dueDateId}
            className={`flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded border bg-surface pl-3 pr-1 text-[12px] font-medium text-tx1 transition-colors duration-150 hover:bg-surface-hover focus-within:ring-2 focus-within:ring-accent ${
              errors.dueDate ? "border-danger/60" : "border-hairline"
            }`}
          >
            <span className="text-tx2">Due date</span>
            <input
              id={dueDateId}
              type="date"
              aria-label="Due date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              aria-invalid={errors.dueDate ? true : undefined}
              className="h-[24px] w-[112px] rounded bg-surface-hover/70 px-2 text-[11px] font-medium tabular-nums text-tx1 outline-none"
            />
          </label>
          {/* Estimated effort in hours (wire v1.3): the timeline's hollow
              duration bar scales from it (hours / the member's capacity). */}
          <label
            htmlFor={estimateId}
            className={`flex h-8 shrink-0 cursor-text items-center gap-1.5 rounded border bg-surface pl-3 pr-1 text-[12px]font-medium text-tx1 transition-colors duration-150 hover:bg-surface-hover focus-within:ring-2 focus-within:ring-accent ${
              errors.estimatedEffortHours ? "border-danger/60" : "border-hairline"
            }`}
          >
            <span className="text-tx2">Estimate</span>
            <input
              id={estimateId}
              type="number"
              aria-label="Estimated effort in hours"
              min={0.5}
              step={0.5}
              value={estimate}
              onChange={(event) => setEstimate(event.target.value)}
              aria-invalid={errors.estimatedEffortHours ? true : undefined}
              className="h-[24px] w-[64px] rounded bg-surface-hover/70 px-2 text-[11px] font-medium tabular-nums text-tx1 outline-none"
            />
            <span className="pr-2 text-[10px] text-tx3">h</span>
          </label>
        </div>
        {errors.dueDate || errors.estimatedEffortHours ? (
          <p className={`mt-2 ${errorTextClass}`}>
            {errors.dueDate ?? errors.estimatedEffortHours}
          </p>
        ) : null}

        <div className="mt-4 flex flex-col gap-1.5">
          {subTaskRows.map((row, index) => (
            <div key={row.key} className="flex flex-wrap items-center gap-1.5">
              <span aria-hidden="true" className="w-4 shrink-0 text-center text-[11px] leading-8 text-tx4">
                {index === subTaskRows.length - 1 ? "└" : "├"}
              </span>
              <input
                ref={(el) => {
                  if (el !== null) subTaskTitleRefs.current.set(row.key, el);
                  else subTaskTitleRefs.current.delete(row.key);
                }}
                type="text"
                aria-label={`Sub-task title ${index + 1}`}
                value={row.title}
                onChange={(event) =>
                  updateSubTaskRow(row.key, { title: event.target.value })
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addSubTaskRow();
                  }
                }}
                placeholder="Sub-task title"
                autoComplete="off"
                className="h-8 min-w-[140px] flex-1 rounded-md border border-hairline bg-surface px-2.5 text-[12px] text-tx1 outline-none placeholder:text-tx4 focus:border-accent"
              />
              <span className="relative inline-flex shrink-0">
                <select
                  aria-label={`Sub-task assignee ${index + 1}`}
                  value={row.assigneeId ?? ""}
                  onChange={(event) =>
                    updateSubTaskRow(row.key, { assigneeId: event.target.value || null })
                  }
                  className={rowSelectClass}
                >
                  <option value="">Unassigned</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
                </select>
                <ChevronDownIcon className="pointer-events-none absolute right-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-tx4" />
              </span>
              <Menu
                buttonLabel={`Sub-task priority ${index + 1}`}
                buttonClassName={`${pillClass} w-24 sm:w-28`}
                panelClassName="w-44"
                options={subTaskPriorityOptions(row)}
                button={
                  <span className="flex min-w-0 items-center gap-1.5">
                    <PriorityIcon priority={row.priority} className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{PRIORITY_META[row.priority].label}</span>
                  </span>
                }
              />
              <button
                type="button"
                aria-label={`Remove sub-task ${index + 1}`}
                title="Remove sub-task"
                onClick={() => removeSubTaskRow(row.key)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-tx4 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <XIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={addSubTaskRow}
            className="flex h-8 items-center gap-1.5 self-start rounded-md px-2 text-[12px] font-medium text-tx2 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <PlusIcon className="h-3.5 w-3.5 text-tx3" />
            Add sub-task
          </button>
        </div>
        {subTaskError !== null ? (
          <p className={`mt-1.5 ${errorTextClass}`}>{subTaskError}</p>
        ) : null}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button type="submit" className={buttonBrand}>
            Create task
          </button>
        </div>
      </form>
    </Modal>
  );
}
