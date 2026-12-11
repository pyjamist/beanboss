/**
 * The role-aware Dashboard scope + the UI mirror of the ACL matrix
 * (User Login epic, task E39.7; docs/auth/FRONTEND.md §6 and §10).
 *
 * Pure functions over plain data - no React, no store - so the scoping and
 * every affordance rule are unit-testable (FRONTEND.md §12 names
 * `auth-scope.test.ts`). The shell applies them once and passes the result
 * down; the components stay role-blind, exactly as they are
 * project-scoping-blind today.
 *
 * §10 (the Developer Dashboard): a Developer sees the cards computed over
 * THEIR work - tasks assigned to them, the projects those tasks live in, and
 * the activity naming any of it. The unused-capacity card needs no special
 * case: `unusedCapacity` derives its roster from the tasks' assignees, so
 * member-scoped tasks scope the roster (and therefore the available/used
 * hours) automatically.
 *
 * §6 (the matrix): the affordance predicates mirror what the server enforces
 * (backend/authz.py). The server stays the enforcer - these only decide what
 * to RENDER, and a mismatch shows up as a server 403, never as a hole.
 */
import type {
  ActivityEvent,
  MemberRole,
  Project,
  Story,
  Task,
  TaskComment,
} from "./types";

// ---------------------------------------------------------------------------
// §10 - the Developer Dashboard scope
// ---------------------------------------------------------------------------

/** Tasks assigned to the member (D3's "own tasks"). Unassigned tasks belong
 *  to nobody, so they are in no one's scope. */
export function scopeTasksToMember(tasks: Task[], myMemberId: string | null): Task[] {
  if (myMemberId === null) return [];
  return tasks.filter((task) => task.assigneeId === myMemberId);
}

/** The projects that contain at least one of the given tasks - the Projects
 *  card's count and the graph's filter both read this set (§10). */
export function projectsContainingTasks(tasks: Task[], projects: Project[]): Project[] {
  const ids = new Set(tasks.map((task) => task.projectId));
  return projects.filter((project) => ids.has(project.id));
}

/**
 * Activity scoped to the member's world (E6.2/D6's entityId rule, applied to
 * a person instead of a project): an event belongs to the scope when it names
 * one of their tasks, the projects those tasks live in, or the stories those
 * tasks reference. Text matching on titles is deliberately not used - it
 * breaks on renames and collisions (the lesson E6.2 recorded).
 */
export function scopeActivityToMember(
  activity: ActivityEvent[],
  tasks: Task[],
  projects: Project[],
  stories: Story[],
): ActivityEvent[] {
  const related = new Set<string>();
  for (const task of tasks) related.add(task.id);
  for (const project of projects) related.add(project.id);
  const storyIds = new Set(
    tasks.map((task) => task.storyId).filter((id): id is string => id !== null),
  );
  for (const story of stories) {
    if (storyIds.has(story.id)) related.add(story.id);
  }
  return activity.filter(
    (event) => event.entityId !== null && related.has(event.entityId),
  );
}

export interface AuthScopeInput {
  role: MemberRole | null;
  myMemberId: string | null;
  tasks: Task[];
  projects: Project[];
  stories: Story[];
  activity: ActivityEvent[];
}

export interface AuthScopeOutput {
  tasks: Task[];
  projects: Project[];
  activity: ActivityEvent[];
  /** True when the member scoping was applied (a Developer with a Member id). */
  scoped: boolean;
}

/**
 * Apply the §10 scope. A Manager (or an unresolved role) gets the inputs back
 * UNCHANGED - the Manager's Dashboard must stay byte-identical to today's (the
 * task's definition of done).
 */
export function applyAuthScope(input: AuthScopeInput): AuthScopeOutput {
  const { role, myMemberId, tasks, projects, stories, activity } = input;
  if (role !== "developer" || myMemberId === null) {
    return { tasks, projects, activity, scoped: false };
  }
  const myTasks = scopeTasksToMember(tasks, myMemberId);
  const myProjects = projectsContainingTasks(myTasks, projects);
  return {
    tasks: myTasks,
    projects: myProjects,
    activity: scopeActivityToMember(activity, myTasks, myProjects, stories),
    scoped: true,
  };
}


// ---------------------------------------------------------------------------
// §6 - the affordance mirror (the server enforces; this only renders)
// ---------------------------------------------------------------------------

/** Entity writes (projects / stories / teams / members): Manager-only. */
export function canWriteEntities(role: MemberRole | null): boolean {
  return role === "manager";
}

/** Task deletion: Manager-only ("✗ always" for a Developer, D3). */
export function canDeleteTask(role: MemberRole | null): boolean {
  return role === "manager";
}

/**
 * Task editing: a Manager any task; a Developer only the tasks assigned to
 * them. An Unassigned task is Manager-only - no one "is" the assignee, so the
 * own-tasks rule never matches it (DESIGN.md §6). Kanban drag gating uses the
 * same predicate: a Developer drags only their own cards.
 *
 * An unresolved role (null - anonymous or mid-bootstrap) grants nothing: the
 * UI offers no affordance it cannot back.
 */
export function canEditTask(
  role: MemberRole | null,
  myMemberId: string | null,
  task: Pick<Task, "assigneeId">,
): boolean {
  if (role === "manager") return true;
  if (role !== "developer") return false;
  return myMemberId !== null && task.assigneeId === myMemberId;
}

/** Task creation: open to both roles, any assignee (§6). */
export function canCreateTask(role: MemberRole | null): boolean {
  return role === "manager" || role === "developer";
}

/** Comments: posting is open; editing or deleting is own-or-Manager. */
export function canWriteComment(
  role: MemberRole | null,
  myMemberId: string | null,
  comment: Pick<TaskComment, "authorId">,
): boolean {
  if (role === "manager") return true;
  if (role !== "developer") return false;
  return myMemberId !== null && comment.authorId === myMemberId;
}

/** Labels: creating is open to both; deleting is Manager-only. */
export function canDeleteLabel(role: MemberRole | null): boolean {
  return role === "manager";
}

/** Role changes: Manager-only, and never your own (flagged #9). */
export function canChangeRole(
  role: MemberRole | null,
  myMemberId: string | null,
  targetMemberId: string,
): boolean {
  return role === "manager" && targetMemberId !== myMemberId;
}

/** The workspace assignee control + the backup surface: Manager-only (#10). */
export function canManageWorkspace(role: MemberRole | null): boolean {
  return role === "manager";
}

// ---------------------------------------------------------------------------
// §6.1 - the capability bundle
// ---------------------------------------------------------------------------

/**
 * Everything a surface needs to decide what to render, derived once from the
 * auth slice (FRONTEND.md §6.1). The booleans are the §6 matrix rows that do
 * not depend on a specific entity; the three functions take the entity they
 * are asked about (a task, a comment, a member id).
 *
 * `capabilities()` is a PURE factory so the bundle's shape is unit-testable
 * without React (the vitest suite runs in a node environment - no DOM, no
 * testing-library); `useCapabilities()` in ./use-capabilities is the thin
 * `useSyncExternalStore` wrapper the views call.
 */
export interface Capabilities {
  /** The per-workspace role in the active workspace (null = unresolved). */
  role: MemberRole | null;
  /** The signed-in Member's id in the active workspace (null = unresolved). */
  myMemberId: string | null;
  /** Entity writes - projects / stories / teams / members: Manager-only. */
  writeEntities: boolean;
  /** Task deletion (row menu, panel ⋯, definition page): Manager-only. */
  deleteTask: boolean;
  /** Task creation (board `+`, `n`, topbar, empty states, drill-downs). */
  createTask: boolean;
  /** Label deletion in the picker: Manager-only. */
  deleteLabel: boolean;
  /** The workspace-assignee control and the backup surface: Manager-only. */
  manageWorkspace: boolean;
  /** Task editing - Manager any task; Developer own-assignee only. */
  editTask(task: Pick<Task, "assigneeId">): boolean;
  /** Comment change/delete - Manager any; Developer own comments only. */
  writeComment(comment: Pick<TaskComment, "authorId">): boolean;
  /** Role change - Manager-only, and never your own (flagged #9). */
  changeRole(memberId: string): boolean;
}

/**
 * Build the bundle for one (role, member) pair. An unresolved role grants
 * nothing: the UI never offers an affordance it cannot back (the server stays
 * the enforcer either way - a mismatch surfaces as a 403, never as a hole).
 */
export function capabilities(
  role: MemberRole | null,
  myMemberId: string | null,
): Capabilities {
  return {
    role,
    myMemberId,
    writeEntities: canWriteEntities(role),
    deleteTask: canDeleteTask(role),
    createTask: canCreateTask(role),
    deleteLabel: canDeleteLabel(role),
    manageWorkspace: canManageWorkspace(role),
    editTask: (task) => canEditTask(role, myMemberId, task),
    writeComment: (comment) => canWriteComment(role, myMemberId, comment),
    changeRole: (memberId) => canChangeRole(role, myMemberId, memberId),
  };
}