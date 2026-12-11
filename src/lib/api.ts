/**
 * REST client for the BeanBoss API (the FastAPI service in backend/).
 *
 * The browser performs every CRUD operation through this API - the service
 * owns persistence (SQLite), validation (the wire contract in schema/), and
 * the business rules (activity feed, derived progress, dependency DAG,
 * assignee rules). Bodies use the workspace wire format (snake_case); the
 * converters in ./schema keep the mapping in one tested place.
 */
import { fromWire, toWire, type WorkspaceData, type WireDocument } from "./schema";
import type {
  Account,
  ActivityEvent,
  CommentReaction,
  Label,
  Member,
  MemberRole,
  Membership,
  Project,
  ReactionEmoji,
  Story,
  Task,
  TaskComment,
  Team,
  Workspace,
} from "./types";

/**
 * Base URL of the API. Defaults to the host that is serving this page on
 * port 8100 (the service binds 0.0.0.0), so a browser on another machine
 * reaches the right service without configuration. Overridable via
 * NEXT_PUBLIC_API_BASE_URL.
 */
function defaultApiBase(): string {
  if (typeof window === "undefined") return "http://localhost:8100";
  return `http://${window.location.hostname}:8100`;
}
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? defaultApiBase();

/** An API failure with a human-readable message (shown in the notice bar). */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * The 401 hook (FRONTEND.md §1): the auth slice registers a handler here -
 * every request funnels through this wrapper, so a 401 (session expiry,
 * revocation, logout elsewhere) flips the slice to anon: the shell swaps to
 * LoginView and the workspace store clears. Until a handler is registered
 * (the pre-auth boot), 401s surface as ordinary ApiErrors.
 */
let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      headers: { "Content-Type": "application/json" },
      // The session cookie is HttpOnly + SameSite=Lax; the app (:3030) →
      // API (:8100) is same-site cross-origin, so every call must carry
      // credentials (FRONTEND.md §1/§5). Harmless pre-auth (no cookies
      // exist yet).
      credentials: "include",
      ...init,
    });
  } catch {
    throw new ApiError("Cannot reach the BeanBoss API — is it running? (npm run dev:api)", 0);
  }
  if (response.status === 401) unauthorizedHandler?.();
  if (response.status === 204) return undefined as T;
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail =
      body !== null &&
      typeof body === "object" &&
      "detail" in body &&
      typeof (body as { detail: unknown }).detail === "string"
        ? ((body as { detail: string }).detail)
        : `Request failed (${response.status}).`;
    throw new ApiError(detail, response.status);
  }
  return body as T;
}

// ---------------------------------------------------------------------------
// Single-entity wire mapping (delegated to the tested toWire/fromWire)
// ---------------------------------------------------------------------------

/**
 * The synthetic workspace block for single-entity mapping: toWire/fromWire
 * require a complete document, but these helpers extract exactly one entity
 * - the placeholder never reaches the wire.
 */
const MAPPING_WORKSPACE: Workspace = {
  id: "workspace-beanboss",
  name: "BeanBoss",
  assigneeMemberId: null,
  createdAt: "",
  updatedAt: "",
};

function emptyData(overrides: Partial<WorkspaceData> = {}): WorkspaceData {
  return {
    workspace: MAPPING_WORKSPACE,
    teams: [],
    members: [],
    projects: [],
    stories: [],
    labels: [],
    tasks: [],
    taskComments: [],
    commentReactions: [],
    activities: [],
    ...overrides,
  };
}

function emptyWire(): WireDocument {
  return toWire(emptyData());
}

const teamToWire = (t: Team) => toWire(emptyData({ teams: [t] })).teams[0];
const memberToWire = (m: Member) => toWire(emptyData({ members: [m] })).members[0];
const projectToWire = (p: Project) => toWire(emptyData({ projects: [p] })).projects[0];
const storyToWire = (s: Story) => toWire(emptyData({ stories: [s] })).stories[0];
const taskToWire = (t: Task) => toWire(emptyData({ tasks: [t] })).tasks[0];

const teamFromWire = (w: WireDocument["teams"][number]) =>
  fromWire({ ...emptyWire(), teams: [w] }).teams[0];
const memberFromWire = (w: WireDocument["members"][number]) =>
  fromWire({ ...emptyWire(), members: [w] }).members[0];
const projectFromWire = (w: WireDocument["projects"][number]) =>
  fromWire({ ...emptyWire(), projects: [w] }).projects[0];
const storyFromWire = (w: WireDocument["stories"][number]) =>
  fromWire({ ...emptyWire(), stories: [w] }).stories[0];
const taskFromWire = (w: WireDocument["tasks"][number]) =>
  fromWire({ ...emptyWire(), tasks: [w] }).tasks[0];
const activityFromWire = (w: WireDocument["activities"][number]) =>
  fromWire({ ...emptyWire(), activities: [w] }).activities[0];
const labelFromWire = (w: WireDocument["labels"][number]): Label => ({
  id: w.id,
  name: w.name,
  color: w.color,
});
const labelToWire = (l: Label): WireDocument["labels"][number] => ({
  id: l.id,
  name: l.name,
  color: l.color,
});
const commentToWire = (c: TaskComment): WireDocument["task_comments"][number] => ({
  id: c.id,
  task_id: c.taskId,
  author_id: c.authorId,
  body: c.body,
  created_at: c.createdAt,
  updated_at: c.updatedAt,
});
const commentFromWire = (w: WireDocument["task_comments"][number]): TaskComment => ({
  id: w.id,
  taskId: w.task_id,
  authorId: w.author_id,
  body: w.body,
  createdAt: w.created_at,
  updatedAt: w.updated_at,
});
const reactionFromWire = (w: WireDocument["comment_reactions"][number]): CommentReaction => ({
  id: w.id,
  commentId: w.comment_id,
  // Wire v1.4: the reaction's person is the author (renamed from owner_id -
  // the "owner" concept is fully deprecated, docs/auth/TERMINOLOGY.md §2).
  authorId: w.author_id,
  // Runtime-validated against REACTION_EMOJIS by the wire contract; the wire
  // type only carries string.
  emoji: w.emoji as ReactionEmoji,
  createdAt: w.created_at,
});

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

/** Load the whole workspace (the service always answers 200; an empty
 * document is a valid state). */
async function loadWorkspace(): Promise<WorkspaceData> {
  const doc = await request<WireDocument>("/api/v1/workspace");
  return fromWire(doc);
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

function tasksQuery(params: Record<string, string | undefined>): string {
  const parts = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}=${encodeURIComponent(value as string)}`);
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

async function listTasks(params: Record<string, string | undefined> = {}): Promise<Task[]> {
  const list = await request<WireDocument["tasks"]>(`/api/v1/tasks${tasksQuery(params)}`);
  return list.map(taskFromWire);
}

const createTask = (task: Task) =>
  request<WireDocument["tasks"][number]>(
    "/api/v1/tasks",
    { method: "POST", body: JSON.stringify(taskToWire(task)) },
  ).then(taskFromWire);

const updateTask = (task: Task) =>
  request<WireDocument["tasks"][number]>(
    `/api/v1/tasks/${encodeURIComponent(task.id)}`,
    { method: "PATCH", body: JSON.stringify(taskToWire(task)) },
  ).then(taskFromWire);

const deleteTask = (id: string) =>
  request<void>(`/api/v1/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });

// ---------------------------------------------------------------------------
// Labels (wire v1.1)
// ---------------------------------------------------------------------------

async function listLabels(): Promise<Label[]> {
  const list = await request<WireDocument["labels"]>("/api/v1/labels");
  return list.map(labelFromWire);
}

/** Create-on-the-fly: the client generates the id, the name must be unique
 * case-insensitively (409 duplicate_name otherwise). */
const createLabel = (label: Label) =>
  request<WireDocument["labels"][number]>(
    "/api/v1/labels",
    { method: "POST", body: JSON.stringify(labelToWire(label)) },
  ).then(labelFromWire);

/** Deleting a label cascades the task links (tasks keep existing, unlinked). */
const deleteLabel = (id: string) =>
  request<void>(`/api/v1/labels/${encodeURIComponent(id)}`, { method: "DELETE" });

// ---------------------------------------------------------------------------
// Comments + reactions (wire v1.1)
// ---------------------------------------------------------------------------

/** Post a comment (client-supplied full document - the task-create pattern;
 *  the service validates the task/author references and owns the
 *  task_commented activity event). */
const createComment = (comment: TaskComment) =>
  request<WireDocument["task_comments"][number]>(
    `/api/v1/tasks/${encodeURIComponent(comment.taskId)}/comments`,
    { method: "POST", body: JSON.stringify(commentToWire(comment)) },
  ).then(commentFromWire);

/** Deleting a comment cascades its reactions. */
const deleteComment = (id: string) =>
  request<void>(`/api/v1/comments/${encodeURIComponent(id)}`, { method: "DELETE" });

/** Toggle one (comment, author, emoji) reaction. The service stamps the
 *  reaction id + timestamp (a toggle has no meaningful client timestamp) and
 *  answers whether it created or removed the reaction (null when removed). */
const toggleReaction = (commentId: string, authorId: string, emoji: ReactionEmoji) =>
  request<{ created: boolean; reaction: WireDocument["comment_reactions"][number] | null }>(
    `/api/v1/comments/${encodeURIComponent(commentId)}/reactions`,
    { method: "POST", body: JSON.stringify({ author_id: authorId, emoji }) },
  ).then((res) => ({
    created: res.created,
    reaction: res.reaction !== null ? reactionFromWire(res.reaction) : null,
  }));

const deleteReaction = (commentId: string, reactionId: string) =>
  request<void>(
    `/api/v1/comments/${encodeURIComponent(commentId)}/reactions/${encodeURIComponent(reactionId)}`,
    { method: "DELETE" },
  );

// ---------------------------------------------------------------------------
// Projects / stories / teams / members / activities
// ---------------------------------------------------------------------------

async function listProjects(): Promise<Project[]> {
  return (await request<WireDocument["projects"]>("/api/v1/projects")).map(projectFromWire);
}
const createProject = (p: Project) =>
  request<WireDocument["projects"][number]>(
    "/api/v1/projects",
    { method: "POST", body: JSON.stringify(projectToWire(p)) },
  ).then(projectFromWire);
const updateProject = (p: Project) =>
  request<WireDocument["projects"][number]>(
    `/api/v1/projects/${encodeURIComponent(p.id)}`,
    { method: "PATCH", body: JSON.stringify(projectToWire(p)) },
  ).then(projectFromWire);
const deleteProject = (id: string) =>
  request<void>(`/api/v1/projects/${encodeURIComponent(id)}`, { method: "DELETE" });

async function listStories(): Promise<Story[]> {
  return (await request<WireDocument["stories"]>("/api/v1/stories")).map(storyFromWire);
}
const createStory = (s: Story) =>
  request<WireDocument["stories"][number]>(
    "/api/v1/stories",
    { method: "POST", body: JSON.stringify(storyToWire(s)) },
  ).then(storyFromWire);
const updateStory = (s: Story) =>
  request<WireDocument["stories"][number]>(
    `/api/v1/stories/${encodeURIComponent(s.id)}`,
    { method: "PATCH", body: JSON.stringify(storyToWire(s)) },
  ).then(storyFromWire);
const deleteStory = (id: string) =>
  request<void>(`/api/v1/stories/${encodeURIComponent(id)}`, { method: "DELETE" });

async function listTeams(): Promise<Team[]> {
  return (await request<WireDocument["teams"]>("/api/v1/teams")).map(teamFromWire);
}
const createTeam = (t: Team) =>
  request<WireDocument["teams"][number]>(
    "/api/v1/teams",
    { method: "POST", body: JSON.stringify(teamToWire(t)) },
  ).then(teamFromWire);
const updateTeam = (t: Team) =>
  request<WireDocument["teams"][number]>(
    `/api/v1/teams/${encodeURIComponent(t.id)}`,
    { method: "PATCH", body: JSON.stringify(teamToWire(t)) },
  ).then(teamFromWire);
const deleteTeam = (id: string) =>
  request<void>(`/api/v1/teams/${encodeURIComponent(id)}`, { method: "DELETE" });

async function listMembers(): Promise<Member[]> {
  return (await request<WireDocument["members"]>("/api/v1/members")).map(memberFromWire);
}
const createMember = (m: Member) =>
  request<WireDocument["members"][number]>(
    "/api/v1/members",
    { method: "POST", body: JSON.stringify(memberToWire(m)) },
  ).then(memberFromWire);
const updateMember = (m: Member) =>
  request<WireDocument["members"][number]>(
    `/api/v1/members/${encodeURIComponent(m.id)}`,
    { method: "PATCH", body: JSON.stringify(memberToWire(m)) },
  ).then(memberFromWire);
const deleteMember = (id: string) =>
  request<void>(`/api/v1/members/${encodeURIComponent(id)}`, { method: "DELETE" });

// ---------------------------------------------------------------------------
// Auth + workspace contract (docs/auth/DESIGN.md §4-§5; FRONTEND.md §1-§2).
//
// The server endpoints land with E39.5/E39.6 and the auth UX wires these in
// E39.7 - the client contract is defined here per the docs. ONE wire dialect:
// every endpoint speaks snake_case (AGENTS.md - the wire contract is the
// single source of truth), including the auth payloads that live outside the
// workspace document. The DOMAIN types stay camelCase like every other
// collection, and the *FromWire mappers below are the only place the two
// shapes meet (the same pattern as teamFromWire/memberFromWire above).
// ---------------------------------------------------------------------------

/** The wire shape of the auth payloads (DESIGN §4): an account, a membership,
 *  and the /auth/me document. snake_case on the transport, camelCase in the
 *  domain - mapped by accountFromWire/membershipFromWire/authMeFromWire. */
interface WireAccount {
  id: string;
  login: string;
  display_name: string;
  email: string | null;
}

interface WireMembership {
  workspace_id: string;
  workspace_name: string;
  role: MemberRole;
  is_assignee: boolean;
  member_id: string;
}

interface WireAuthMe {
  account: WireAccount;
  memberships: WireMembership[];
  active_workspace_id: string | null;
}

const accountFromWire = (w: WireAccount): Account => ({
  id: w.id,
  login: w.login,
  displayName: w.display_name,
  email: w.email,
});

const membershipFromWire = (w: WireMembership): Membership => ({
  workspaceId: w.workspace_id,
  workspaceName: w.workspace_name,
  role: w.role,
  isAssignee: w.is_assignee,
  memberId: w.member_id,
});

const authMeFromWire = (w: WireAuthMe): AuthMe => ({
  account: accountFromWire(w.account),
  memberships: w.memberships.map(membershipFromWire),
  activeWorkspaceId: w.active_workspace_id,
});

/** The /auth/me payload (DESIGN §4): the account, the memberships, and the
 *  active workspace id (null when the account has no memberships). */
export interface AuthMe {
  account: Account;
  memberships: Membership[];
  activeWorkspaceId: string | null;
}

/** GET /auth/me - the bootstrap probe (200 authed / 401 anon; the 401 hook
 *  fires through the wrapper). */
const getAuthMe = () =>
  request<WireAuthMe>("/api/v1/auth/me").then(authMeFromWire);

/** POST /auth/login - on failure the generic server string ("Invalid login
 *  or password."); success sets the HttpOnly session cookie and returns the
 *  /auth/me payload. */
const login = (loginName: string, password: string) =>
  request<WireAuthMe>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ login: loginName, password }),
  }).then(authMeFromWire);

/** GET /auth/bootstrap - whether a first-run account can still be created.
 *  One-shot: a fresh install (migration 0016 emptied the seeded workspace) has
 *  no accounts, so this is true exactly once. */
const getBootstrapStatus = () =>
  request<{ available: boolean }>("/api/v1/auth/bootstrap");

/** POST /auth/bootstrap - create the first account, make it the workspace
 *  Manager, and sign in as it. The only way to mint an owner: there is no
 *  signup for an existing workspace. 409 `bootstrap_unavailable` once any
 *  account exists; success returns the same /auth/me payload as login. */
const bootstrap = (loginName: string, displayName: string, password: string) =>
  request<WireAuthMe>("/api/v1/auth/bootstrap", {
    method: "POST",
    body: JSON.stringify({
      login: loginName,
      display_name: displayName,
      password,
    }),
  }).then(authMeFromWire);

/** POST /auth/logout - deletes the session row, clears the cookie. */
const logout = () => request<void>("/api/v1/auth/logout", { method: "POST" });

/** POST /auth/forgot-password - always 200 (no account enumeration); the
 *  OTP is log-delivered (D2) and read from the service log by the operator. */
const forgotPassword = (loginName: string) =>
  request<void>("/api/v1/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ login: loginName }),
  });

/** POST /auth/reset-password - the OTP + the new password (policy: at least
 *  8 characters, must differ from the current one); success invalidates
 *  every session of the account. */
const resetPassword = (loginName: string, code: string, newPassword: string) =>
  request<void>("/api/v1/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ login: loginName, code, new_password: newPassword }),
  });

/** GET /accounts - {id, login, display_name, email} only; never hashes
 *  (logins are quasi-public - they power the People badges). */
const listAccounts = (): Promise<Account[]> =>
  request<WireAccount[]>("/api/v1/accounts").then((list) => list.map(accountFromWire));

/** GET /workspaces - the account's memberships (the switcher data; the
 *  switcher UI itself is future scope, flagged #11). */
const listWorkspaces = (): Promise<Membership[]> =>
  request<WireMembership[]>("/api/v1/workspaces").then((list) => list.map(membershipFromWire));

/** POST /workspaces/{id}/activate - sets the session's active workspace
 *  (membership required). */
const activateWorkspace = (id: string) =>
  request<void>(`/api/v1/workspaces/${encodeURIComponent(id)}/activate`, { method: "POST" });

/** PATCH /workspaces/{id} - {assignee_member_id}: the target must be a
 *  manager-role Member of the workspace, and demoting the current assignee
 *  is blocked until reassigned (flagged #8 - the server's 403 string renders
 *  verbatim). The answer is the workspace row, mapped like every entity. */
const updateWorkspaceAssignee = (id: string, assigneeMemberId: string | null) =>
  request<WireDocument["workspace"]>(`/api/v1/workspaces/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ assignee_member_id: assigneeMemberId }),
  }).then(
    (w) => fromWire({ ...emptyWire(), workspace: w }).workspace,
  );

/** PATCH /members/{id}/role - Manager-only; self-change refused (flagged #9
 *  - the row is inert with a "You can't change your own role" title).
 *
 *  The answer is the MEMBER **WIRE** ROW (FastAPI serializes it through
 *  `response_model=Member`), so it goes through `memberFromWire` like every
 *  other collection in this file. Casting it straight to the domain `Member` -
 *  which is what this did until E39.8 - put a snake_case object into the store:
 *  `teamIds` came back `undefined`, and the People view's team-count memo threw
 *  `Cannot read properties of undefined (reading 'includes')` on the next
 *  render, taking the whole app down ("This page couldn't load"). It was the
 *  only unmapped `request<T>` in the file. Found by e2e/auth-acl-check.js's
 *  role-toggle round trip - and it reproduced identically in a short-lived
 *  browser, so it is a real defect, not harness flakiness. */
const updateMemberRole = (id: string, role: MemberRole) =>
  request<WireDocument["members"][number]>(
    `/api/v1/members/${encodeURIComponent(id)}/role`,
    {
      method: "PATCH",
      body: JSON.stringify({ role }),
    },
  ).then(memberFromWire);

async function listActivities(limit = 50): Promise<ActivityEvent[]> {
  const list = await request<WireDocument["activities"]>(`/api/v1/activities?limit=${limit}`);
  return list.map(activityFromWire);
}

/** The full REST surface; the store and UI consume this object only. */
export const api = {
  loadWorkspace,
  listTasks,
  createTask,
  updateTask,
  deleteTask,
  listProjects,
  createProject,
  updateProject,
  deleteProject,
  listStories,
  createStory,
  updateStory,
  deleteStory,
  listTeams,
  createTeam,
  updateTeam,
  deleteTeam,
  listMembers,
  createMember,
  updateMember,
  deleteMember,
  updateMemberRole,
  listLabels,
  createLabel,
  deleteLabel,
  createComment,
  deleteComment,
  toggleReaction,
  deleteReaction,
  listActivities,
  // Auth + workspace contract (E39.5/E39.6 servers; E39.7 wires the UX).
  getAuthMe,
  login,
  getBootstrapStatus,
  bootstrap,
  logout,
  forgotPassword,
  resetPassword,
  listAccounts,
  listWorkspaces,
  activateWorkspace,
  updateWorkspaceAssignee,
};

/** The workspace snapshot shape consumed by the store and the UI. */
export type { WorkspaceData as WorkspaceSnapshot } from "./schema";
