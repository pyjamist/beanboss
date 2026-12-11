"use client";

/**
 * The auth slice (User Login epic, task E39.7; docs/auth/FRONTEND.md §1).
 *
 * One small external store, same shape as the workspace store in `store.ts`
 * (listeners + `useSyncExternalStore`), because the auth state is read by the
 * shell, the sidebar and every role-gated affordance - and it must be able to
 * change from OUTSIDE React (the 401 hook in `api.ts`).
 *
 * The boot sequence (FRONTEND.md §1):
 *
 *   `bootstrapAuth()` -> GET /auth/me
 *     200  -> authed (account + memberships + active workspace)
 *     401  -> anon   (the shell renders LoginView; no workspace load)
 *     down -> unknown + `notice` (the shell keeps the skeleton and says why;
 *            a user is never asked to sign in to a service that is down)
 *
 * A mid-session 401 (expiry, revocation, logout elsewhere) funnels through
 * `setUnauthorizedHandler`: the workspace store is CLEARED (no stale data
 * survives the transition, and `initStarted` resets so the next sign-in
 * reloads) and the slice flips to anon.
 *
 * Hydration: the server snapshot is always `unknown`, so the server-rendered
 * markup is the skeleton and the client bootstraps into the real state - no
 * mismatch (FRONTEND.md §11).
 */
import { ApiError, api, setUnauthorizedHandler } from "@/lib/api";
import { clearWorkspace } from "@/lib/store";
import type { Account, MemberRole, Membership } from "@/lib/types";

export type AuthStatus = "unknown" | "authed" | "anon";

export interface AuthState {
  status: AuthStatus;
  account: Account | null;
  memberships: Membership[];
  activeWorkspaceId: string | null;
  /** A non-credential failure worth showing (the API is unreachable, the
   *  bootstrap threw). Null on a clean state. */
  notice: string | null;
}

/** The hydration-safe server snapshot: the shell renders the skeleton. */
const UNKNOWN: AuthState = {
  status: "unknown",
  account: null,
  memberships: [],
  activeWorkspaceId: null,
  notice: null,
};

let state: AuthState = UNKNOWN;
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) listener();
}

function set(next: AuthState): void {
  state = next;
  emitChange();
}

export function subscribeAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAuthSnapshot(): AuthState {
  return state;
}

export function getServerAuthSnapshot(): AuthState {
  return UNKNOWN;
}

// ---------------------------------------------------------------------------
// Derived identity (pure - the role matrix reads these)
// ---------------------------------------------------------------------------

function activeMembership(snapshot: AuthState): Membership | undefined {
  return (
    snapshot.memberships.find((m) => m.workspaceId === snapshot.activeWorkspaceId) ??
    snapshot.memberships[0]
  );
}

/** The Member id of the signed-in account in the active workspace. */
export function myMemberId(snapshot: AuthState = state): string | null {
  return activeMembership(snapshot)?.memberId ?? null;
}

/** The per-workspace role in the active workspace (null when anonymous). */
export function role(snapshot: AuthState = state): MemberRole | null {
  return activeMembership(snapshot)?.role ?? null;
}

/** True when the signed-in Member holds the workspace assignee role. */
export function isWorkspaceAssignee(snapshot: AuthState = state): boolean {
  const id = myMemberId(snapshot);
  return snapshot.memberships.some((m) => m.memberId === id && m.isAssignee);
}

/** True when the session may write entities / manage the admin surface. */
export function isManager(snapshot: AuthState = state): boolean {
  return role(snapshot) === "manager";
}


// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

/** Drop to anon and clear the workspace - the single 401 path. */
function handleUnauthorized(): void {
  setUnauthorizedHandler(null);
  clearWorkspace();
  set({ ...UNKNOWN, status: "anon" });
}

function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong.";
}

const BOOT_RETRY_DELAY_MS = 1000;
const BOOT_RETRY_MAX_DELAY_MS = 5000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * "The service is not there yet" - worth retrying. A network-level failure
 * (`ApiError` status 0, thrown by the request wrapper when fetch rejects) or a
 * 5xx is an outage; anything else is an answer, and the shell must stop
 * probing and say so.
 */
function isServiceUnreachable(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 0 || error.status >= 500)
  );
}

/**
 * GET /auth/me - the bootstrap probe. Returns the resulting state; never
 * throws (the shell renders from the state, not from an exception).
 *
 * E39.8: an unreachable service is RETRIED, not terminal. The startup-serving
 * criterion is "an app opened while the API is down … self-heals when the
 * service starts - no reload needed" (e2e/bootstrap-check.js), and the auth
 * probe now sits in FRONT of the workspace load, so a one-shot probe would
 * strand the user on the boot screen: the API comes back, and nothing ever
 * looks again. The retry discipline mirrors `initWorkspace`'s (capped backoff
 * 1s → 5s, the notice shown while it waits) - the two are independent loops
 * because they answer different questions, but a user experiences one recovery.
 *
 * Terminal states: `authed` (200) and `anon` (401 - a credential answer, so
 * retrying would only spam the throttle). Everything else keeps probing.
 */
export async function bootstrapAuth(): Promise<AuthState> {
  setUnauthorizedHandler(handleUnauthorized);
  let delay = BOOT_RETRY_DELAY_MS;
  for (;;) {
    try {
      const me = await api.getAuthMe();
      set({
        status: "authed",
        account: me.account,
        memberships: me.memberships,
        activeWorkspaceId: me.activeWorkspaceId,
        notice: null,
      });
      return state;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        set({ ...UNKNOWN, status: "anon" });
        return state;
      }
      // Stay `unknown` so the shell keeps the boot screen and says WHY, rather
      // than inviting a sign-in that cannot succeed. While the service is
      // merely unreachable that is a waiting state, not a dead end: keep the
      // notice on screen and probe again.
      set({ ...UNKNOWN, notice: messageOf(error) });
      if (!isServiceUnreachable(error)) return state;
      await sleep(delay);
      delay = Math.min(delay * 2, BOOT_RETRY_MAX_DELAY_MS);
    }
  }
}

/**
 * POST /auth/login - on success the slice is authed and the shell's effect
 * loads the workspace. On failure the state stays anon and `notice` carries
 * the server's generic string (nothing enumerates accounts).
 */
export async function signIn(login: string, password: string): Promise<AuthState> {
  setUnauthorizedHandler(handleUnauthorized);
  try {
    const me = await api.login(login, password);
    set({
      status: "authed",
      account: me.account,
      memberships: me.memberships,
      activeWorkspaceId: me.activeWorkspaceId,
      notice: null,
    });
  } catch (error) {
    set({ ...UNKNOWN, status: "anon", notice: messageOf(error) });
  }
  return state;
}

/**
 * POST /auth/bootstrap - the first-run path. A fresh install has no accounts
 * at all (migration 0016 emptied the seeded workspace), so there is nothing to
 * sign in WITH; this mints the owner, makes them the workspace Manager and
 * signs them in in one step. On success the slice is authed and the shell's
 * effect loads the (empty) workspace.
 *
 * Unlike `signIn` this can fail for a reason worth showing verbatim: 409
 * `bootstrap_unavailable` means someone else got there first, and the user
 * should be told to sign in instead.
 */
export async function createWorkspace(
  login: string,
  displayName: string,
  password: string,
): Promise<AuthState> {
  setUnauthorizedHandler(handleUnauthorized);
  try {
    const me = await api.bootstrap(login, displayName, password);
    set({
      status: "authed",
      account: me.account,
      memberships: me.memberships,
      activeWorkspaceId: me.activeWorkspaceId,
      notice: null,
    });
  } catch (error) {
    set({ ...UNKNOWN, status: "anon", notice: messageOf(error) });
  }
  return state;
}

/**
 * POST /auth/logout - the local state clears regardless of the round trip (the
 * cookie is the server's business; a stale session must not keep the workspace
 * on screen).
 */
export async function signOut(): Promise<void> {
  try {
    await api.logout();
  } catch {
    // Offline or already expired: signing out locally is still correct.
  }
  handleUnauthorized();
}

/** Test hook: reset the slice (and the workspace store) to its initial state. */
export function resetAuth(): void {
  setUnauthorizedHandler(null);
  clearWorkspace();
  set(UNKNOWN);
}