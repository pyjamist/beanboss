import {
  projectStatusLabel,
  priorityLabel,
  statusLabel,
  type MemberRole,
  type ProjectStatus,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/types";

const baseBadge =
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2.5 py-0.5 text-[11px] font-medium ring-1 ring-inset";

const STATUS_STYLES: Record<TaskStatus, string> = {
  todo: "bg-status-todo/10 text-tx2 ring-status-todo/40",
  in_progress: "bg-info/10 text-info ring-info/40",
  paused: "bg-status-paused/10 text-warning ring-status-paused/40",
  done: "bg-status-done/10 text-status-done ring-status-done/40",
};

const PRIORITY_STYLES: Record<TaskPriority, string> = {
  high: "bg-danger/10 text-danger ring-danger/40",
  medium: "bg-warning/10 text-warning ring-warning/40",
  low: "bg-status-todo/10 text-tx2 ring-status-todo/40",
};

const PROJECT_STYLES: Record<ProjectStatus, string> = {
  active: "bg-status-done/10 text-status-done ring-status-done/40",
  planning: "bg-info/10 text-info ring-info/40",
  on_hold: "bg-warning/10 text-warning ring-warning/40",
  completed: "bg-status-todo/10 text-tx2 ring-status-todo/40",
};

export function StatusBadge({ status }: { status: TaskStatus }) {
  return <span className={`${baseBadge} ${STATUS_STYLES[status]}`}>{statusLabel(status)}</span>;
}

export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  return (
    <span className={`${baseBadge} ${PRIORITY_STYLES[priority]}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {priorityLabel(priority)}
    </span>
  );
}

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return <span className={`${baseBadge} ${PROJECT_STYLES[status]}`}>{projectStatusLabel(status)}</span>;
}

/**
 * The per-workspace role badge (User Login epic, E39.7; FRONTEND.md §4 "the
 * existing badge visual language" and §7's People rows). Quieter than
 * `baseBadge` - it sits inside a 44px list row and a 216px sidebar footer, so
 * it carries its own compact recipe (10px, px-1.5) with the same semantic
 * tints: Manager reads as the privileged role, Developer as the working one.
 *
 * Extracted from sidebar.tsx so the sidebar chip and the People directory
 * cannot drift - one source for "how a role looks".
 */
export const roleBadgeClass =
  "inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ring-1 ring-inset";

const ROLE_STYLES: Record<MemberRole, string> = {
  manager: "bg-info/10 text-info ring-info/40",
  developer: "bg-status-todo/10 text-tx2 ring-status-todo/40",
};

export function memberRoleLabel(role: MemberRole): string {
  return role === "manager" ? "Manager" : "Developer";
}

export function RoleBadge({ role }: { role: MemberRole }) {
  return <span className={`${roleBadgeClass} ${ROLE_STYLES[role]}`}>{memberRoleLabel(role)}</span>;
}
