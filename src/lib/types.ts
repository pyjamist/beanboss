export const TASK_STATUSES = ["todo", "in_progress", "paused", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ["low", "medium", "high"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const PROJECT_STATUSES = ["active", "planning", "on_hold", "completed"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export interface Task {
  id: string;
  title: string;
  description: string;
  /** Owning project id. Required (wire v1.2): every task belongs to exactly
   *  one project; the default "Backlog" project is the fallback. */
  projectId: string;
  /**
   * Assignee (wire v1.4, D5): the Member this task is assigned to, or null
   * (Unassigned). OPTIONAL - the form no longer requires it; Unassigned is a
   * first-class state (Manager-editable only, docs/auth/DESIGN.md §6).
   */
  assigneeId: string | null;
  /** Owning story id. Required (wire v1.2); the default "Backlog" story is
   *  the fallback. */
  storyId: string;
  /**
   * Id of this task's parent (wire v1.1), or null for a top-level task. Forms a
   * single-parent tree: no self-parent, no cycle at any depth. Deleting a parent
   * orphans its sub-tasks to the top level.
   */
  parentId: string | null;
  /**
   * Ids of prerequisite tasks: this task may not be marked Done until every
   * listed dependency is Done. Must reference existing tasks, must not
   * include the task's own id, and must form an acyclic graph.
   */
  dependsOn: string[];
  /**
   * Ids of labels attached to the task (wire v1.1). Must reference existing
   * labels and must not repeat a label id.
   */
  labelIds: string[];
  status: TaskStatus;
  priority: TaskPriority;
  /** Due date as YYYY-MM-DD (local time). */
  dueDate: string;
  /** ISO datetime. */
  createdAt: string;
  /** ISO datetime. */
  updatedAt: string;
  /**
   * ISO datetime of the last time the task entered its current status
   * (wire v1.1). Server-owned: = createdAt on creation; the service rewrites
   * it exactly when the status changes and preserves it otherwise. The
   * client only reads it (setting it on new tasks = createdAt; updates echo
   * the last-seen value, which the service never trusts).
   */
  statusChangedAt: string;
  /**
   * Estimated effort in hours (wire v1.3): the planning estimate the
   * timeline's hollow duration bar scales from - workdays =
   * estimatedEffortHours / the member's capacityHoursPerDay. Initialized at
   * creation (server default 8h = one workday) and editable on the task
   * forms.
   */
  estimatedEffortHours: number;
}

/**
 * Lightweight task tag (wire v1.1). Deliberately timestamp-free: the list is
 * ordered alphabetically in the UI and a label is never updated - it is
 * created on the fly and deleting it cascades the task links.
 */
export interface Label {
  id: string;
  name: string;
  /** `#rrggbb` lowercase hex, e.g. `#46a758`. */
  color: string;
}

/**
 * The reaction allowlist (wire v1.1), mirroring the backend's
 * REACTION_EMOJIS - the UI renders one toggle per emoji. At most one
 * reaction per (comment, author, emoji), so the UI toggles instead of
 * stacking.
 */
export const REACTION_EMOJIS = ["\u{1F44D}", "\u{1F44E}", "❤️", "\u{1F389}", "😄", "😮"] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

/**
 * A discussion comment on a task (wire v1.1). ``authorId`` is nullable:
 * deleting the member keeps the comment (rendered as "Former member");
 * deleting the task cascades its comments.
 */
export interface TaskComment {
  id: string;
  taskId: string;
  authorId: string | null;
  /** 1–2000 characters. */
  body: string;
  /** ISO datetime. */
  createdAt: string;
  /** ISO datetime. */
  updatedAt: string;
}

/**
 * One member's reaction to a comment (wire v1.1; the person column was
 * renamed from owner_id in v1.4 - the "owner" concept is fully deprecated,
 * docs/auth/TERMINOLOGY.md). At most one per (comment, author, emoji) - the
 * UI toggles instead of stacking. The id and timestamp are service-owned:
 * the client never generates reactions, it only asks the service to toggle
 * one.
 */
export interface CommentReaction {
  id: string;
  commentId: string;
  authorId: string;
  emoji: ReactionEmoji;
  /** ISO datetime (service-stamped). */
  createdAt: string;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  status: ProjectStatus;
  /** Completion percentage, 0–100. */
  progress: number;
  /** ISO datetime. */
  createdAt: string;
  /** ISO datetime. */
  updatedAt: string;
}

export interface Team {
  id: string;
  name: string;
  description: string;
  /** ISO datetime. */
  createdAt: string;
  /** ISO datetime. */
  updatedAt: string;
}

/**
 * The per-workspace role (wire v1.4): the privilege level - "manager" or
 * "developer" (docs/auth/DESIGN.md §6; the server stays the enforcer, the UI
 * mirrors). Legacy people migrated from the Owner era are developers.
 */
export const MEMBER_ROLES = ["manager", "developer"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/**
 * A Member is a person IN the workspace (wire v1.4; the Owner entity is fully
 * deprecated - docs/auth/TERMINOLOGY.md).
 */
export interface Member {
  id: string;
  name: string;
  /**
   * Team memberships (wire v1.4, D6): many-to-many - may be empty ("No team"
   * is a first-class state, flagged #1).
   */
  teamIds: string[];
  /**
   * Effective working hours per day (wire v1.3): the person's planning
   * capacity. The timeline's estimated-duration bars divide a task's
   * estimatedEffortHours by this value, and the dashboard's unused-capacity
   * metric sums roster x capacity x window. Server default 8 (one workday)
   * when a pre-v1.3 payload omits it; editable on the member form.
   */
  capacityHoursPerDay: number;
  /** Per-workspace role (wire v1.4). */
  role: MemberRole;
  /**
   * The linked login account (auth domain - accounts live outside the
   * workspace document), or null: a member without an account cannot log in.
   */
  accountId: string | null;
  /** ISO datetime. */
  createdAt: string;
  /** ISO datetime. */
  updatedAt: string;
}

/**
 * A login account (auth domain - docs/auth/DESIGN.md §4). The wire shape is
 * snake_case (`display_name`); api.ts maps it here exactly like every other
 * collection. Never hashes - logins are quasi-public.
 */
export interface Account {
  id: string;
  login: string;
  displayName: string;
  email: string | null;
}

/**
 * The workspace root block (wire v1.4): the document is per-workspace.
 */
export interface Workspace {
  id: string;
  name: string;
  /**
   * The workspace-level responsibility: a manager-role Member of this
   * workspace, or null (nobody holds it yet).
   */
  assigneeMemberId: string | null;
  /** ISO datetime. */
  createdAt: string;
  /** ISO datetime. */
  updatedAt: string;
}

/**
 * One membership of the signed-in account (the /auth/me payload,
 * docs/auth/DESIGN.md §4). The wire shape is snake_case (`workspace_id`,
 * `is_assignee`, …); api.ts maps it here like every other collection.
 */
export interface Membership {
  workspaceId: string;
  workspaceName: string;
  role: MemberRole;
  /** True when this member holds the workspace assignee responsibility. */
  isAssignee: boolean;
  memberId: string;
}

export interface Story {
  id: string;
  name: string;
  description: string;
  /** Completion percentage, 0–100. Derived from linked tasks. */
  progress: number;
  /** ISO datetime. */
  createdAt: string;
  /** ISO datetime. */
  updatedAt: string;
}

export type ActivityType =
  | "task_created"
  | "task_updated"
  | "task_status_changed"
  | "task_deleted"
  | "task_commented"
  | "project_created"
  | "project_updated"
  | "project_deleted"
  | "story_created"
  | "story_updated"
  | "story_deleted"
  | "team_created"
  | "team_updated"
  | "team_deleted"
  | "member_created"
  | "member_updated"
  | "member_deleted"
  | "system";

export interface ProjectInput {
  name: string;
  description: string;
  status: ProjectStatus;
  progress: number;
}

export interface TeamInput {
  name: string;
  description: string;
}

export interface MemberInput {
  name: string;
  /** Team memberships (D6); the form allows empty ("No team"). */
  teamIds: string[];
  /** Effective working hours per day (wire v1.3); the form validates > 0. */
  capacityHoursPerDay: number;
  /**
   * Per-workspace role (E39.7 §7): the member form's role select, default
   * Developer. On EDIT a change is routed through the dedicated
   * `PATCH /members/{id}/role` endpoint (never through the member PATCH), so
   * the server's two refusals still apply - your own role (flagged #9) and
   * demoting the workspace assignee (flagged #8).
   */
  role: MemberRole;
}

export interface StoryInput {
  name: string;
  description: string;
  progress: number;
}

export type ActivityEntityType = "task" | "project" | "story" | "team" | "member";

/**
 * Denormalized reference to the entity an activity event refers to, so the
 * timeline stays meaningful even after the entity is deleted.
 */
export interface ActivityEntityRef {
  entityType: ActivityEntityType | null;
  entityId: string | null;
  entityLabel: string | null;
}

export interface ActivityEvent {
  id: string;
  type: ActivityType;
  /** Referenced entity kind; null for system events. */
  entityType: ActivityEntityType | null;
  /** Id of the referenced entity; null for system events. */
  entityId: string | null;
  /** Denormalized display name of the referenced entity. */
  entityLabel: string | null;
  message: string;
  /** ISO datetime. */
  timestamp: string;
}

export interface TaskInput {
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string;
  /** Required (wire v1.2): the form must always send a project id. */
  projectId: string;
  /**
   * Assignee (wire v1.4, D5): OPTIONAL - null means Unassigned (the form
   * offers an explicit "Unassigned" option; the validation requirement was
   * dropped with the Owner-era rules).
   */
  assigneeId: string | null;
  /** Required (wire v1.2): the form must always send a story id. */
  storyId: string;
  dependsOn: string[];
  /** Label ids (wire v1.1); quick-create leaves this empty. */
  labelIds: string[];
  /**
   * Estimated effort in hours (wire v1.3). Initialized at creation (the
   * forms default to 8h = one workday) and editable; the form validates > 0.
   */
  estimatedEffortHours: number;
}

// E33.1: "graph" is no longer a view - the throughput graph is embedded in
// the Dashboard (between the two card rows); see dashboard-graph.tsx.
export const VIEWS = ["dashboard", "tasks", "projects", "stories", "people", "kanban", "timeline", "dependencies", "search"] as const;
export type View = (typeof VIEWS)[number];

export function statusLabel(status: TaskStatus): string {
  if (status === "todo") return "Todo";
  if (status === "in_progress") return "In Progress";
  if (status === "paused") return "Paused";
  return "Done";
}

export function priorityLabel(priority: TaskPriority): string {
  if (priority === "high") return "High";
  if (priority === "medium") return "Medium";
  return "Low";
}

export function projectStatusLabel(status: ProjectStatus): string {
  if (status === "active") return "Active";
  if (status === "planning") return "Planning";
  if (status === "on_hold") return "On hold";
  return "Completed";
}
