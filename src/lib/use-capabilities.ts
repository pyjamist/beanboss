"use client";

/**
 * `useCapabilities()` - the §6 role-conditional UI matrix as a hook
 * (docs/auth/FRONTEND.md §6.1).
 *
 * One subscription to the auth slice, memoized on the two values every
 * predicate derives from (the role and the signed-in Member's id), so a view
 * that renders a gated affordance calls this and stays role-blind in its
 * signature - no context layer, no new prop plumbing through the shell
 * (the pattern §6.1 settled on).
 *
 * Hydration: the server snapshot is `unknown`, so the server-rendered bundle
 * grants nothing. That is harmless because the shell never renders a gated
 * surface anonymously - the auth gate replaces the whole shell until the
 * session resolves (FRONTEND.md §1) - and it is the safe default: a control
 * the client cannot back is a control that does not render.
 */
import { useMemo, useSyncExternalStore } from "react";

import { capabilities, type Capabilities } from "@/lib/auth-scope";
import {
  getAuthSnapshot,
  getServerAuthSnapshot,
  myMemberId,
  role as roleOf,
  subscribeAuth,
} from "@/lib/auth";

export function useCapabilities(): Capabilities {
  const auth = useSyncExternalStore(subscribeAuth, getAuthSnapshot, getServerAuthSnapshot);
  const currentRole = roleOf(auth);
  const memberId = myMemberId(auth);
  // Memoized on the primitives: `auth` is a new object on every slice change,
  // but the bundle only depends on the two derived values, so an unrelated
  // transition (a notice clearing, a membership list refreshing) does not
  // invalidate every gated subtree's memo.
  return useMemo(() => capabilities(currentRole, memberId), [currentRole, memberId]);
}