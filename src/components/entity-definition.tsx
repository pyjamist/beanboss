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
import { formatTimestamp } from "@/lib/dates";
import {
  validateMemberDraft,
  validateProjectDraft,
  validateStoryDraft,
  validateTeamDraft,
} from "@/lib/entities";
import {
  buttonGhost,
  buttonPrimary,
  errorTextClass,
  fieldClass,
  fieldInvalidClass,
  iconButton,
} from "@/lib/styles";
import type {
  Member,
  MemberInput,
  MemberRole,
  Project,
  ProjectInput,
  ProjectStatus,
  Story,
  StoryInput,
  Task,
  Team,
  TeamInput,
} from "@/lib/types";
import { Field } from "./field";
import { Menu, type MenuOption } from "./menu";
import { ChevronDownIcon, ChevronLeftIcon, MoreHorizontalIcon, TrashIcon } from "./icons";

export type EntityKind = "project" | "story" | "team" | "member";
export type Entity = Project | Story | Team | Member;
export type EntityInput = ProjectInput | StoryInput | TeamInput | MemberInput;

const KIND_TITLE: Record<EntityKind, string> = {
  project: "Project",
  story: "Story",
  team: "Team",
  member: "Member",
};

const NAME_PLACEHOLDER: Record<EntityKind, string> = {
  project: "e.g. Billing service rewrite",
  story: "e.g. Faster first run",
  team: "e.g. Platform team",
  member: "Full name",
};

const DESCRIPTION_PLACEHOLDER: Record<EntityKind, string> = {
  project: "What is this project and why does it matter?",
  story: "What outcome does this story deliver?",
  team: "What does this team work on?",
  member: "",
};

const PROJECT_STATUS_ORDER: ProjectStatus[] = [
  "active",
  "planning",
  "on_hold",
  "completed",
];

const PROJECT_STATUS_META: Record<ProjectStatus, { label: string; dotClass: string }> = {
  active: { label: "Active", dotClass: "bg-accent" },
  planning: { label: "Planning", dotClass: "bg-info" },
  on_hold: { label: "On hold", dotClass: "bg-warning" },
  completed: { label: "Completed", dotClass: "bg-status-done" },
};

const menuValueClass =
  "flex w-full items-center justify-between gap-2 rounded-md border border-hairline bg-surface px-2.5 py-1.5 text-left text-[12px] text-tx1 transition-colors hover:bg-surface-hover";

interface EntityDraftErrors {
  name?: string;
  description?: string;
  progress?: string;
  /** E35.1: member's effective hours per day (wire v1.3). */
  capacityHoursPerDay?: string;
}

interface EntityDefinitionProps {
  kind: EntityKind;
  /** The entity being edited; null = create mode. */
  entity: Entity | null;
  teams: Team[];
  members: Member[];
  tasks: Task[];
  /** Auto-save seam (E11.3 pattern): the shell commits valid pending edits
   *  when a left-nav item is clicked while the page is open. */
  autoSaveRef?: { current: (() => void) | null };
  onClose: () => void;
  /** Header delete: the shell closes the page, then opens the existing
   *  confirm dialog (RESTRICT guards live in the mutation handlers). */
  onDelete: () => void;
  onSave: (input: EntityInput) => void;
}

/**
 * Entity definition page (E18.1): the shared create/edit landing surface for
 * project/story/team/member, on the task-definition chrome - an in-shell
 * absolute page (the sidebar stays visible; the shell hides the topbar while
 * the page is open, D-E13). The name is the page title, the description sits
 * below it, and the per-entity fields live in the 420px Properties column
 * alongside derived counts and timestamps. Keyboard: Esc closes (an open
 * menu owns Escape first), ⌘/Ctrl+↵ submits. The four legacy modal forms
 * (project/story/team/owner-form.tsx) are deleted; every New/Edit entity
 * entry point opens this page.
 */
export function EntityDefinition({
  kind,
  entity,
  teams,
  members,
  tasks,
  autoSaveRef,
  onClose,
  onDelete,
  onSave,
}: EntityDefinitionProps) {
  const progressId = useId();
  const capacityFieldId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  const project = kind === "project" ? (entity as Project | null) : null;
  const story = kind === "story" ? (entity as Story | null) : null;
  const team = kind === "team" ? (entity as Team | null) : null;
  const member = kind === "member" ? (entity as Member | null) : null;
  const isEdit = entity !== null;

  const [name, setName] = useState(entity?.name ?? "");
  const [description, setDescription] = useState(
    entity !== null && "description" in entity ? entity.description : "",
  );
  const [status, setStatus] = useState<ProjectStatus>(project?.status ?? "active");
  const [progress, setProgress] = useState(
    project !== null ? String(project.progress) : story !== null ? String(story.progress) : "0",
  );
  const [teamIds, setTeamIds] = useState<string[]>(member?.teamIds ?? []);
  // E39.7 §7: the per-workspace role (default Developer - the safe role). The
  // form is a Manager-only surface (the entry points are gated on the matrix),
  // and a change on EDIT is routed through the role endpoint by the mutations
  // layer, so the server's refusals still apply.
  const [role, setRole] = useState<MemberRole>(member?.role ?? "developer");
  // Effective working hours per day (wire v1.3): defaults to 8 (one workday)
  // for a new member; the string form keeps the input editable.
  const [capacity, setCapacity] = useState(
    member ? String(member.capacityHoursPerDay) : "8",
  );
  const [errors, setErrors] = useState<EntityDraftErrors>({});

  // Derived counts for the Properties column (never editable).
  const linkedCount = useMemo(() => {
    if (project !== null) return tasks.filter((t) => t.projectId === project.id).length;
    if (story !== null) return tasks.filter((t) => t.storyId === story.id).length;
    if (team !== null) return members.filter((o) => o.teamIds.includes(team.id)).length;
    if (member !== null) return tasks.filter((t) => t.assigneeId === member.id).length;
    return 0;
  }, [project, story, team, member, tasks, members]);

  // E39.7 §7: the Teams multi-select's trigger value - the selected team names,
  // or "No team" when the membership is empty (a first-class state, D6).
  const teamSummary = useMemo(() => {
    const names = teamIds
      .map((id) => teams.find((team) => team.id === id)?.name)
      .filter((name): name is string => name !== undefined);
    return names.length > 0 ? names.join(", ") : "No team";
  }, [teamIds, teams]);

  // Auto-save (E11.3 pattern): a VALUE comparison against the mounted values,
  // so a clean page never marks itself dirty on dev double-mounts.
  const dirtyRef = useRef(false);
  const baselineRef = useRef<string | null>(null);
  const signature = [kind, name, description, status, progress, teamIds.join(","), role, capacity].join("|");
  useEffect(() => {
    if (baselineRef.current === null) {
      baselineRef.current = signature;
      return;
    }
    if (signature !== baselineRef.current) dirtyRef.current = true;
  }, [signature]);

  function validate(): EntityDraftErrors {
    if (kind === "project") return validateProjectDraft({ name, description, progress });
    if (kind === "story") return validateStoryDraft({ name, description, progress });
    if (kind === "team") return validateTeamDraft({ name, description });
    return validateMemberDraft({ name, teamIds, capacityHoursPerDay: capacity });
  }

  function buildInput(): EntityInput {
    const trimmed = name.trim();
    if (kind === "project") {
      return { name: trimmed, description: description.trim(), status, progress: Number(progress) };
    }
    if (kind === "story") {
      return { name: trimmed, description: description.trim(), progress: Number(progress) };
    }
    if (kind === "team") {
      return { name: trimmed, description: description.trim() };
    }
    return {
      name: trimmed,
      teamIds,
      capacityHoursPerDay: Number(capacity),
      role,
    };
  }

  const latestCommitRef = useRef<() => void>(() => {});
  useEffect(() => {
    // Rebuilt on every render on purpose: the seam must always see the
    // latest draft when the shell invokes it.
    latestCommitRef.current = () => {
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      if (Object.keys(validate()).length > 0) return;
      onSave(buildInput());
    };
  });
  useEffect(() => {
    if (!autoSaveRef) return;
    autoSaveRef.current = () => latestCommitRef.current();
    return () => {
      autoSaveRef.current = null;
    };
  }, [autoSaveRef]);

  const statusOptions: MenuOption[] = useMemo(
    () =>
      PROJECT_STATUS_ORDER.map((value) => ({
        label: PROJECT_STATUS_META[value].label,
        icon: (
          <span className={`h-2 w-2 shrink-0 rounded-full ${PROJECT_STATUS_META[value].dotClass}`} />
        ),
        checked: status === value,
        onSelect: () => setStatus(value),
      })),
    [status],
  );

  // Esc closes the page unless a menu owns the key (the Menu registers a
  // document-capture handler when open; a present [role=menu] is open).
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

  // Focus the name on mount and keep Tab cycling inside the page.
  useEffect(() => {
    nameRef.current?.focus();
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

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    onSave(buildInput());
  }

  const lowerKind = KIND_TITLE[kind].toLowerCase();
  const progressHint =
    isEdit && linkedCount > 0
      ? `Progress tracks the ${linkedCount} linked ${
          linkedCount === 1 ? "task" : "tasks"
        } automatically.`
      : undefined;

  return (
    <div
      ref={pageRef}
      className="absolute inset-0 z-20 flex flex-col bg-bg"
      role="dialog"
      aria-labelledby="entity-definition-heading"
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
            id="entity-definition-heading"
            className="truncate text-[13px] font-medium tracking-tight text-tx1"
          >
            {isEdit ? `${KIND_TITLE[kind]} · Edit` : `New ${lowerKind}`}
          </h2>
          <div className="ml-auto flex items-center gap-2">
            {isEdit ? (
              <Menu
                buttonLabel={`More actions for this ${lowerKind}`}
                buttonTitle="More actions"
                align="end"
                panelClassName="w-48"
                button={<MoreHorizontalIcon className="h-4 w-4" />}
                buttonClassName={iconButton}
                options={[
                  {
                    label: `Delete ${lowerKind}`,
                    icon: <TrashIcon className="h-3.5 w-3.5" />,
                    onSelect: onDelete,
                  },
                ]}
              />
            ) : null}
            <button type="button" className={buttonGhost} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className={buttonPrimary}>
              {isEdit ? "Save changes" : `Create ${lowerKind}`}
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex min-h-full w-full flex-col lg:flex-row">
            <div className="min-w-0 flex-1 px-4 pb-10 pt-6 sm:px-6 lg:px-10 lg:pt-10">
              <input
                ref={nameRef}
                type="text"
                aria-label="Name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={NAME_PLACEHOLDER[kind]}
                autoComplete="off"
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={errors.name ? "entity-name-error" : undefined}
                className={`w-full border-0 bg-transparent p-0 font-display text-[22px] font-semibold leading-7 tracking-tight text-tx1 outline-none placeholder:text-tx4 ${
                  errors.name
                    ? "underline decoration-danger/60 decoration-2 underline-offset-4"
                    : ""
                }`}
              />
              {errors.name ? (
                <p id="entity-name-error" className={`mt-2 ${errorTextClass}`}>
                  {errors.name}
                </p>
              ) : null}

              {kind !== "member" ? (
                <>
                  <textarea
                    aria-label="Description"
                    rows={6}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder={DESCRIPTION_PLACEHOLDER[kind]}
                    aria-invalid={errors.description ? true : undefined}
                    className={`mt-5 min-h-[140px] w-full resize-y border-0 bg-transparent text-[13px] leading-[1.6] text-tx1 outline-none placeholder:text-tx4 ${
                      errors.description
                        ? "underline decoration-danger/60 decoration-2 underline-offset-4"
                        : ""
                    }`}
                  />
                  {errors.description ? (
                    <p className={`mt-1.5 ${errorTextClass}`}>{errors.description}</p>
                  ) : null}
                </>
              ) : null}
            </div>

            <div className="w-full shrink-0 border-t border-hairline px-4 py-6 sm:px-6 lg:w-[420px] lg:border-l lg:border-t-0 lg:px-5 lg:pt-10">
              <p className="text-[10px] font-medium text-tx3">Properties</p>
              <div className="mt-4 space-y-4">
                {kind === "project" ? (
                  <div className="flex items-center gap-3">
                    <span className="w-24 shrink-0 text-[11px] text-tx3">Status</span>
                    <div className="min-w-0 flex-1">
                      <Menu
                        buttonLabel="Status"
                        buttonClassName="w-full"
                        panelClassName="w-44"
                        options={statusOptions}
                        button={
                          <span className={menuValueClass}>
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${PROJECT_STATUS_META[status].dotClass}`}
                              />
                              <span className="truncate">{PROJECT_STATUS_META[status].label}</span>
                            </span>
                            <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-tx3" />
                          </span>
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {kind === "project" || kind === "story" ? (
                  <Field
                    label="Progress"
                    htmlFor={progressId}
                    layout="row"
                    error={errors.progress}
                    hint={progressHint}
                  >
                    <input
                      id={progressId}
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      value={progress}
                      onChange={(event) => setProgress(event.target.value)}
                      className={`${fieldClass} w-full ${errors.progress ? fieldInvalidClass : ""}`}
                      aria-invalid={errors.progress ? true : undefined}
                      aria-describedby={errors.progress ? `${progressId}-error` : undefined}
                    />
                  </Field>
                ) : null}

                {kind === "member" ? (
                  /* E39.7 §7 / D6: Member↔Team is many-to-many, so the field is
                     a multi-select built on the LabelPicker interaction pattern
                     (a Menu of checked options, `keepOpen` so several can be
                     toggled in one opening). "No team" is a first-class state -
                     deselecting everything is valid, which is why there is no
                     team error any more. Rendered as span+Menu like the project
                     Status row: a Menu trigger has no input id for a <label>. */
                  <div className="flex items-start gap-3">
                    <span className="w-24 shrink-0 pt-1.5 text-[11px] text-tx3">Teams</span>
                    <div className="min-w-0 flex-1">
                      {teams.length === 0 ? (
                        <p className="rounded-md border border-hairline bg-surface px-3 py-2 text-[11px] text-tx2">
                          No teams yet. Create a team first, then add members to it.
                        </p>
                      ) : (
                        <>
                          <Menu
                            buttonLabel="Teams"
                            buttonClassName="w-full"
                            panelClassName="w-56"
                            options={teams.map((team) => ({
                              label: team.name,
                              checked: teamIds.includes(team.id),
                              keepOpen: true,
                              onSelect: () =>
                                setTeamIds((current) =>
                                  current.includes(team.id)
                                    ? current.filter((id) => id !== team.id)
                                    : [...current, team.id],
                                ),
                            }))}
                            button={
                              <span className={menuValueClass}>
                                <span className="min-w-0 truncate">{teamSummary}</span>
                                <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-tx3" />
                              </span>
                            }
                          />
                          <p className="mt-1.5 text-[11px] text-tx3">
                            A member may belong to several teams, or to none —
                            deselect every team for “No team”.
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                ) : null}

                {kind === "member" ? (
                  /* E39.7 §7: the role select (default Developer). The mutations
                     layer routes a change on an EXISTING member through
                     PATCH /members/{id}/role, so the server's two refusals -
                     your own role (flagged #9) and demoting the workspace
                     assignee (flagged #8) - still apply and render verbatim. */
                  <div className="flex items-center gap-3">
                    <span className="w-24 shrink-0 text-[11px] text-tx3">Role</span>
                    <div className="min-w-0 flex-1">
                      <Menu
                        buttonLabel="Role"
                        buttonClassName="w-full"
                        panelClassName="w-44"
                        options={(["developer", "manager"] as MemberRole[]).map((value) => ({
                          label: value === "manager" ? "Manager" : "Developer",
                          checked: role === value,
                          onSelect: () => setRole(value),
                        }))}
                        button={
                          <span className={menuValueClass}>
                            <span className="min-w-0 truncate">
                              {role === "manager" ? "Manager" : "Developer"}
                            </span>
                            <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-tx3" />
                          </span>
                        }
                      />
                      <p className="mt-1.5 text-[11px] text-tx3">
                        A Manager writes entities and deletes tasks; a Developer
                        writes only the tasks assigned to them.
                      </p>
                    </div>
                  </div>
                ) : null}

                {kind === "member" ? (
                  <Field
                    label="Capacity / day"
                    htmlFor={capacityFieldId}
                    layout="row"
                    error={errors.capacityHoursPerDay}
                    hint="Effective working hours per day — the timeline scales a task's estimate by it, and the unused-capacity metric sums it."
                  >
                    <input
                      id={capacityFieldId}
                      type="number"
                      min={0.5}
                      max={24}
                      step={0.5}
                      value={capacity}
                      onChange={(event) => setCapacity(event.target.value)}
                      className={`${fieldClass} w-full ${errors.capacityHoursPerDay ? fieldInvalidClass : ""}`}
                      aria-invalid={errors.capacityHoursPerDay ? true : undefined}
                      aria-describedby={errors.capacityHoursPerDay ? `${capacityFieldId}-error` : undefined}
                    />
                  </Field>
                ) : null}

                <hr className="border-hairline" />

                <div className="flex items-center gap-3">
                  <span className="w-24 shrink-0 text-[11px] text-tx3">
                    {kind === "team" ? "Members" : "Tasks"}
                  </span>
                  <span className="min-w-0 flex-1 text-[12px] tabular-nums text-tx2">
                    {linkedCount}
                  </span>
                </div>

                {isEdit ? (
                  <>
                    <div className="flex items-center gap-3">
                      <span className="w-24 shrink-0 text-[11px] text-tx3">Created</span>
                      <span className="min-w-0 flex-1 truncate text-[12px] text-tx2">
                        {formatTimestamp(entity.createdAt)}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="w-24 shrink-0 text-[11px] text-tx3">Updated</span>
                      <span className="min-w-0 flex-1 truncate text-[12px] text-tx2">
                        {formatTimestamp(entity.updatedAt)}
                      </span>
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}