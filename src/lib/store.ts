"use client";

import { ApiError, api, API_BASE, type WorkspaceSnapshot } from "@/lib/api";
import type {
  Account,
  ActivityEvent,
  CommentReaction,
  Label,
  Member,
  Project,
  Story,
  Task,
  TaskComment,
  Team,
  Workspace,
} from "@/lib/types";

/**
 * In-memory client snapshot of the workspace.
 *
 * Every CRUD operation goes through the BeanBoss REST API (backend/), which
 * owns persistence (SQLite) and the business rules (activity feed, derived
 * progress, dependency DAG, membership). The components subscribe to these
 * snapshots. Writes are two-phase (E21.1): the mutation's REST response is
 * applied granularly (upsertTask / removeTaskCascade / …) so the UI paints in
 * the same round trip, and the authoritative full snapshot follows - the
 * post-mutation refresh and the SSE resync - so the client can never drift
 * from the service. The selected-project context is pure UI state (not
 * workspace data) and is kept in memory only.
 */

interface Snapshots {
  workspace: Workspace;
  tasks: Task[];
  projects: Project[];
  stories: Story[];
  teams: Team[];
  members: Member[];
  labels: Label[];
  taskComments: TaskComment[];
  commentReactions: CommentReaction[];
  activities: ActivityEvent[];
  /**
   * The login accounts (GET /accounts; E39.7 §7). Deliberately NOT part of
   * `WorkspaceSnapshot`: accounts are auth-domain data (they carry password
   * hashes and live outside the workspace document), so the workspace
   * endpoint never returns them. They are loaded alongside it and refreshed
   * on the same convergence path, because the People directory renders the
   * linked logins next to the members.
   */
  accounts: Account[];
  selectedProjectId: string;
}

/** Referentially stable placeholder until the first snapshot lands (the
 *  hydration-safe server snapshot; the shell shows the skeleton regardless). */
const EMPTY_WORKSPACE: Workspace = {
  id: "workspace-beanboss",
  name: "BeanBoss",
  assigneeMemberId: null,
  createdAt: "",
  updatedAt: "",
};

const EMPTY: Snapshots = {
  workspace: EMPTY_WORKSPACE,
  tasks: [],
  projects: [],
  stories: [],
  teams: [],
  members: [],
  labels: [],
  taskComments: [],
  commentReactions: [],
  activities: [],
  accounts: [],
  selectedProjectId: "all",
};

let snapshots: Snapshots = { ...EMPTY };

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of [...listeners]) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Replace every collection with the server's workspace snapshot. */
export function applyServerSnapshot(data: WorkspaceSnapshot): void {
  snapshots = {
    ...snapshots,
    workspace: data.workspace,
    tasks: data.tasks,
    projects: data.projects,
    stories: data.stories,
    teams: data.teams,
    members: data.members,
    labels: data.labels,
    taskComments: data.taskComments,
    commentReactions: data.commentReactions,
    activities: data.activities,
  };
  emitChange();
}

let initStarted = false;

/**
 * Apply the login-account list (GET /accounts) - the People directory's
 * badges (E39.7 §7: "logins appear here for everyone, hashes never"; the
 * endpoint answers `{id, login, display_name, email}` only).
 *
 * Kept out of `applyServerSnapshot` on purpose: the workspace document does
 * not carry accounts (they are auth-domain rows, not exportable data), so
 * the two loads are separate calls that happen to be triggered together.
 */
export function applyAccounts(accounts: Account[]): void {
  snapshots = { ...snapshots, accounts };
  emitChange();
}

/**
 * Fetch the accounts. NON-FATAL by design: a failure here costs the People
 * directory its login column and nothing else - the workspace itself is
 * already on screen, and the next convergence pass retries. (Throwing would
 * make a cosmetic gap look like a failed workspace load.)
 */
export async function loadAccounts(): Promise<void> {
  try {
    applyAccounts(await api.listAccounts());
  } catch {
    // Swallowed: the directory renders without logins until the next sync.
  }
}

/** Errors meaning "the service is not reachable yet" - worth retrying. */
function isRetryable(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 0 || error.status === 502 || error.status === 503 || error.status === 504)
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Load the workspace from the API, retrying with capped backoff while the
 * service is not (yet) reachable - so an app that started before the API
 * self-heals without a refresh. The service applies its alembic migrations
 * at startup, so the database (and the data it holds) is ready by the time
 * the first request lands. Resolves once the workspace is loaded; rejects
 * only on a non-retryable failure (the error state is reflected in the
 * connection snapshot).
 */
export async function initWorkspace(): Promise<void> {
  if (initStarted) return;
  initStarted = true;
  let delay = 1000;
  for (;;) {
    let data: WorkspaceSnapshot;
    try {
      data = await api.loadWorkspace();
    } catch (error) {
      if (!isRetryable(error)) {
        setConnection(
          error instanceof ApiError
            ? { status: "error", detail: error.message }
            : { status: "error", detail: "Could not load the workspace." },
        );
        throw error;
      }
      setConnection({ status: "connecting", detail: "Waiting for the BeanBoss service…" });
      await sleep(delay);
      delay = Math.min(delay * 2, 5000);
      continue;
    }
    try {
      applyServerSnapshot(data);
    } catch (error) {
      setConnection(
        error instanceof ApiError
          ? { status: "error", detail: error.message }
          : { status: "error", detail: "Could not load the workspace." },
      );
      throw error;
    }
    setConnection(CONNECTION_READY);
    startRealtime();
    // The login accounts ride along (non-fatal - see loadAccounts).
    void loadAccounts();
    return;
  }
}

// ---------------------------------------------------------------------------
// Workspace convergence (SSE + the serialized sync worker)
//
// The service is the hub for every open client: after each successful
// mutation it sends a `workspace_changed` event on /api/v1/events. Every
// convergence trigger - the post-mutation refresh, that event, an SSE
// reconnect, the browser coming back online, and the tab regaining
// focus/visibility - funnels into ONE worker (`requestWorkspaceSync`), so
// the client can never drift and can never stay stale:
//
//   - a single fetch is in flight at a time and snapshots are applied
//     strictly in order, so an older fetch can never be applied after a
//     newer state (the last-arriver-wins race that rolled the UI back);
//   - a trigger that arrives while a fetch is running collapses into
//     exactly one follow-up, so no change event can be lost;
//   - a failed load is retried with capped backoff instead of being
//     swallowed. The old "EventSource reconnects on its own" self-heal only
//     held when the SSE stream itself dropped: a transient GET /workspace
//     failure, a missed event, or a half-open connection (sleep, network
//     switch) left the client stale until a manual reload. The retry plus
//     the focus/visibility/online triggers make a stale tab self-heal the
//     moment it is looked at, with no reload.
// ---------------------------------------------------------------------------

const SYNC_RETRY_DELAY_MS = 1000;
const SYNC_RETRY_MAX_DELAY_MS = 5000;

let eventSource: EventSource | null = null;
let syncInFlight = false;
let syncPending = false;
let syncRetryTimer: ReturnType<typeof setTimeout> | null = null;
let syncRetryDelayMs = SYNC_RETRY_DELAY_MS;

/** Fetch + apply the full workspace snapshot once. True on success. */
async function loadWorkspaceOnce(): Promise<boolean> {
  try {
    applyServerSnapshot(await api.loadWorkspace());
    // The accounts ride the same convergence path (non-fatal).
    void loadAccounts();
    return true;
  } catch {
    return false;
  }
}

function scheduleSyncRetry(): void {
  if (syncRetryTimer !== null) return;
  syncRetryTimer = setTimeout(() => {
    syncRetryTimer = null;
    requestWorkspaceSync();
  }, syncRetryDelayMs);
  syncRetryDelayMs = Math.min(syncRetryDelayMs * 2, SYNC_RETRY_MAX_DELAY_MS);
}

/**
 * Request a full workspace resync - the one convergence path (see the
 * section header). Coalesced and in-order; on failure the sync retries with
 * capped backoff, and any new trigger cancels the pending retry and syncs
 * immediately. Never throws: callers (the mutation path, the SSE listeners)
 * are triggers, not error reporters - a snapshot-load failure must not be
 * mistaken for a failed mutation.
 */
export function requestWorkspaceSync(): void {
  if (syncRetryTimer !== null) {
    clearTimeout(syncRetryTimer);
    syncRetryTimer = null;
  }
  if (syncInFlight) {
    syncPending = true;
    return;
  }
  syncInFlight = true;
  void (async () => {
    try {
      do {
        syncPending = false;
        if (await loadWorkspaceOnce()) {
          syncRetryDelayMs = SYNC_RETRY_DELAY_MS;
        } else {
          scheduleSyncRetry();
          return;
        }
      } while (syncPending);
    } finally {
      syncInFlight = false;
    }
  })();
}

/** The SSE listeners, tracked so a sign-out can remove them: closing an
 *  EventSource does not drop the window/document listeners registered
 *  alongside it, and a re-connect after sign-in must not double them up. */
let realtimeListeners: Array<[EventTarget, string, EventListener]> = [];

function addRealtimeListener(
  target: EventTarget,
  type: string,
  handler: EventListener,
): void {
  target.addEventListener(type, handler);
  realtimeListeners.push([target, type, handler]);
}

function removeRealtimeListeners(): void {
  for (const [target, type, handler] of realtimeListeners) {
    target.removeEventListener(type, handler);
  }
  realtimeListeners = [];
}

/** Open the SSE channel (once, after the initial load). Reconnects after a
 *  dropped connection are handled by EventSource itself; the `onopen`
 *  resync is what makes a reconnecting client converge to the current state. */
function startRealtime(): void {
  if (typeof window === "undefined" || eventSource !== null) return;
  // The session cookie is HttpOnly + SameSite=Lax: EventSource only sends it
  // with credentials enabled (FRONTEND.md §1), and the SSE route is
  // authenticated since E39.6.
  const source = new EventSource(`${API_BASE}/api/v1/events`, { withCredentials: true });
  let firstOpen = true;
  source.onopen = () => {
    if (firstOpen) {
      firstOpen = false; // initWorkspace's load already applied the state
      return;
    }
    requestWorkspaceSync(); // (re)connected after a drop — resync to current state
  };
  addRealtimeListener(source, "workspace_changed", () => {
    requestWorkspaceSync();
  });
  // The browser's network state is the coarser signal: when connectivity
  // comes back (after an offline period, a Wi-Fi switch, a laptop lid
  // closing and opening), converge to the current state even if no new
  // change event has arrived since the connection dropped.
  addRealtimeListener(window, "online", () => {
    requestWorkspaceSync();
  });
  // A half-open connection (sleep, network switch) delivers no event and no
  // error - the stream looks alive while the client is stale. The tab
  // regaining focus/visibility is the user's own convergence signal: one
  // idempotent resync per return, so a stale tab heals the moment it is
  // looked at, with no reload.
  addRealtimeListener(window, "focus", () => {
    requestWorkspaceSync();
  });
  addRealtimeListener(document, "visibilitychange", () => {
    if (document.visibilityState === "visible") requestWorkspaceSync();
  });
  eventSource = source;
}

// ---------------------------------------------------------------------------
// Service connection state (useSyncExternalStore)
// ---------------------------------------------------------------------------

export type ConnectionState =
  | { status: "connecting"; detail: string }
  | { status: "ready" }
  | { status: "error"; detail: string };

const CONNECTION_CONNECTING: ConnectionState = {
  status: "connecting",
  detail: "Connecting to the BeanBoss service…",
};
const CONNECTION_READY: ConnectionState = { status: "ready" };
let connection: ConnectionState = CONNECTION_CONNECTING;

function setConnection(next: ConnectionState): void {
  connection = next;
  emitChange();
}

export function getConnectionSnapshot(): ConnectionState {
  return connection;
}
export function getServerConnectionSnapshot(): ConnectionState {
  // Referentially stable for useSyncExternalStore (see the other server
  // snapshots below).
  return CONNECTION_CONNECTING;
}

// ---------------------------------------------------------------------------
// Client / server snapshot accessors (useSyncExternalStore)
// ---------------------------------------------------------------------------

// useSyncExternalStore requires the server snapshot to be referentially
// stable across calls (a fresh [] per call makes React warn about an
// infinite loop and can loop during SSR), so the empty fallbacks are cached.
const EMPTY_TASKS: Task[] = [];
const EMPTY_ACTIVITY: ActivityEvent[] = [];
const EMPTY_PROJECTS: Project[] = [];
const EMPTY_TEAMS: Team[] = [];
const EMPTY_MEMBERS: Member[] = [];
const EMPTY_STORIES: Story[] = [];
const EMPTY_LABELS: Label[] = [];
const EMPTY_COMMENTS: TaskComment[] = [];
const EMPTY_REACTIONS: CommentReaction[] = [];
const EMPTY_ACCOUNTS: Account[] = [];

export function getTasksSnapshot(): Task[] {
  return snapshots.tasks;
}
export function getServerTasksSnapshot(): Task[] {
  return EMPTY_TASKS;
}
export function getActivitySnapshot(): ActivityEvent[] {
  return snapshots.activities;
}
export function getServerActivitySnapshot(): ActivityEvent[] {
  return EMPTY_ACTIVITY;
}
export function getProjectsSnapshot(): Project[] {
  return snapshots.projects;
}
export function getServerProjectsSnapshot(): Project[] {
  return EMPTY_PROJECTS;
}
export function getTeamsSnapshot(): Team[] {
  return snapshots.teams;
}
export function getServerTeamsSnapshot(): Team[] {
  return EMPTY_TEAMS;
}
export function getMembersSnapshot(): Member[] {
  return snapshots.members;
}
export function getServerMembersSnapshot(): Member[] {
  return EMPTY_MEMBERS;
}
export function getWorkspaceSnapshot(): Workspace {
  return snapshots.workspace;
}
export function getServerWorkspaceSnapshot(): Workspace {
  return EMPTY_WORKSPACE;
}
export function getAccountsSnapshot(): Account[] {
  return snapshots.accounts;
}
export function getServerAccountsSnapshot(): Account[] {
  return EMPTY_ACCOUNTS;
}
export function getStoriesSnapshot(): Story[] {
  return snapshots.stories;
}
export function getServerStoriesSnapshot(): Story[] {
  return EMPTY_STORIES;
}
export function getLabelsSnapshot(): Label[] {
  return snapshots.labels;
}
export function getServerLabelsSnapshot(): Label[] {
  return EMPTY_LABELS;
}
export function getCommentsSnapshot(): TaskComment[] {
  return snapshots.taskComments;
}
export function getServerCommentsSnapshot(): TaskComment[] {
  return EMPTY_COMMENTS;
}
export function getReactionsSnapshot(): CommentReaction[] {
  return snapshots.commentReactions;
}
export function getServerReactionsSnapshot(): CommentReaction[] {
  return EMPTY_REACTIONS;
}

export function getSelectedProjectSnapshot(): string {
  return snapshots.selectedProjectId;
}
export function getServerSelectedProjectSnapshot(): string {
  return "all";
}
export function setSelectedProjectStore(id: string): void {
  snapshots = { ...snapshots, selectedProjectId: id };
  emitChange();
}

// ---------------------------------------------------------------------------
// Granular instant apply (E21.1)
//
// Two-phase write model: when a mutation's REST response lands, the caller
// applies it to the snapshot here (the mutation paints in the same round
// trip), and the authoritative full snapshot still follows - the
// post-mutation refresh and the SSE resync - so the client can never drift
// from the service. The instant apply is a paint-ahead hint, never a source
// of truth: any later full snapshot overwrites it.
//
// The activity feed is intentionally NOT instant-applied: its ids, messages,
// and second-precision timestamps are service-stamped, and the client cannot
// construct them. It converges on the same full-snapshot pass.
// ---------------------------------------------------------------------------

function replaceById<T extends { id: string }>(items: T[], next: T): T[] {
  const index = items.findIndex((item) => item.id === next.id);
  if (index === -1) return [...items, next];
  const copy = [...items];
  copy[index] = next;
  return copy;
}

function removeById<T extends { id: string }>(items: T[], id: string): T[] {
  return items.filter((item) => item.id !== id);
}

type CollectionKey = "projects" | "stories" | "teams" | "members" | "labels";

function upsertIn(key: CollectionKey, entity: { id: string }): void {
  const items = snapshots[key] as { id: string }[];
  snapshots = { ...snapshots, [key]: replaceById(items, entity) };
  emitChange();
}

function removeIn(key: CollectionKey, id: string): void {
  const items = snapshots[key] as { id: string }[];
  snapshots = { ...snapshots, [key]: removeById(items, id) };
  emitChange();
}

/** Replace or append a task (create/update responses). */
export function upsertTask(task: Task): void {
  snapshots = { ...snapshots, tasks: replaceById(snapshots.tasks, task) };
  emitChange();
}

/** Remove a task with the server's cascades: its comments and those
 *  comments' reactions. Dependency edges and label links live on the task
 *  objects themselves (dependsOn / labelIds), so they go with the task. */
export function removeTaskCascade(taskId: string): void {
  const commentIds = new Set(
    snapshots.taskComments.filter((comment) => comment.taskId === taskId).map((c) => c.id),
  );
  snapshots = {
    ...snapshots,
    tasks: removeById(snapshots.tasks, taskId),
    taskComments: snapshots.taskComments.filter((comment) => !commentIds.has(comment.id)),
    commentReactions: snapshots.commentReactions.filter((r) => !commentIds.has(r.commentId)),
  };
  emitChange();
}

export function upsertProject(project: Project): void {
  upsertIn("projects", project);
}
/** Project deletes are RESTRICT-guarded server-side (linked tasks), so a
 *  successful delete never leaves a dangling reference. */
export function removeProject(id: string): void {
  removeIn("projects", id);
}

export function upsertStory(story: Story): void {
  upsertIn("stories", story);
}
export function removeStory(id: string): void {
  removeIn("stories", id);
}

export function upsertTeam(team: Team): void {
  upsertIn("teams", team);
}
/** Team deletes CASCADE their memberships server-side (wire v1.4, flagged
 *  #2): the members survive and lose the team link - the mutations layer
 *  strips the link from the instant-apply state too. */
export function removeTeam(id: string): void {
  removeIn("teams", id);
}

export function upsertMember(member: Member): void {
  upsertIn("members", member);
}
/** Member deletes are guarded server-side (reassign the tasks assigned to
 *  them first); the assignee FK is ON DELETE SET NULL as a safety net -
 *  deleting a member unassigns their tasks rather than blocking. */
export function removeMember(id: string): void {
  removeIn("members", id);
}

/**
 * Replace the workspace root block (E39.7 §8): the workspace-assignee
 * mutation answers with the updated row, and painting it in the same round
 * trip is what makes the People header read the new assignee immediately.
 * The authoritative value still arrives on the post-mutation resync.
 */
export function upsertWorkspace(workspace: Workspace): void {
  snapshots = { ...snapshots, workspace };
  emitChange();
}

export function upsertLabel(label: Label): void {
  upsertIn("labels", label);
}

/** Remove a label with the DDL cascade: strip the id from the linked tasks'
 *  labelIds (the tasks keep existing). */
export function removeLabelCascade(labelId: string): void {
  snapshots = {
    ...snapshots,
    labels: removeById(snapshots.labels, labelId),
    tasks: snapshots.tasks.map((task) =>
      task.labelIds.includes(labelId)
        ? { ...task, labelIds: task.labelIds.filter((label) => label !== labelId) }
        : task,
    ),
  };
  emitChange();
}

/** Replace or append a comment. */
export function upsertComment(comment: TaskComment): void {
  snapshots = {
    ...snapshots,
    taskComments: replaceById(snapshots.taskComments, comment),
  };
  emitChange();
}

/** Remove a comment with the server's cascade: its reactions. */
export function removeCommentCascade(commentId: string): void {
  snapshots = {
    ...snapshots,
    taskComments: removeById(snapshots.taskComments, commentId),
    commentReactions: snapshots.commentReactions.filter((r) => r.commentId !== commentId),
  };
  emitChange();
}

/** Replace or append a reaction. */
export function upsertReaction(reaction: CommentReaction): void {
  snapshots = {
    ...snapshots,
    commentReactions: replaceById(snapshots.commentReactions, reaction),
  };
  emitChange();
}

export function removeReaction(reactionId: string): void {
  snapshots = {
    ...snapshots,
    commentReactions: removeById(snapshots.commentReactions, reactionId),
  };
  emitChange();
}

// ---------------------------------------------------------------------------
// Sign-out / 401 reset (User Login epic, task E39.7)
// ---------------------------------------------------------------------------

/**
 * Drop every workspace snapshot and return the store to its pre-boot state.
 *
 * The auth slice calls this on sign-out and on any mid-session 401 (FRONTEND.md
 * §1): no stale data may survive the transition. Three details matter:
 *
 * - `initStarted` resets, so the NEXT sign-in loads the workspace again - the
 *   one-shot guard would otherwise leave a freshly authenticated user staring
 *   at an empty document;
 * - the SSE channel closes AND its window/document listeners are removed (a
 *   signed-out client must not keep resyncing a workspace it can no longer
 *   read, and a re-connect must not double the listeners);
 * - the connection state goes back to "connecting", so the shell's existing
 *   boot UI is what the user sees next.
 */
export function clearWorkspace(): void {
  if (syncRetryTimer !== null) {
    clearTimeout(syncRetryTimer);
    syncRetryTimer = null;
  }
  syncRetryDelayMs = SYNC_RETRY_DELAY_MS;
  syncInFlight = false;
  syncPending = false;
  removeRealtimeListeners();
  if (eventSource !== null) {
    eventSource.close();
    eventSource = null;
  }
  initStarted = false;
  snapshots = { ...EMPTY };
  connection = CONNECTION_CONNECTING;
  emitChange();
}
