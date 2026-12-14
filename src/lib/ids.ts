/** Generate a unique id, preferring the native randomUUID when available. */
export function createId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Generate an entity-scoped id (`task-…`, `project-…`, `story-…`,
 * `team-…`, `member-…`, `activity-…`). The kind prefix makes foreign
 * references self-describing in files and debug output, and satisfies the
 * wire schema's id patterns; uniqueness comes from the random component.
 * (Wire v1.4: the "owner" kind became "member" - the Owner entity is fully
 * deprecated, docs/auth/TERMINOLOGY.md.)
 */
export function createEntityId(
  kind: "task" | "project" | "story" | "team" | "member" | "activity" | "label" | "comment",
): string {
  return `${kind}-${createId()}`;
}

/**
 * Derive a stable, tracker-style display key (e.g. "BB-1K2L3M") from an entity
 * id. Derived from the id itself, so the same entity always gets the same
 * key across sessions and tabs.
 */
export function displayKey(id: string, prefix: string): string {
  const tail = id.replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
  return `${prefix}-${tail || "000000"}`;
}

/**
 * Project namespaces carried by client-chosen task ids (wire pattern
 * `task-[a-z0-9-]+`): `task-kwb-…` is KaamWaliB-ai work, `task-bb-…` is
 * BeanBoss work. The uppercased namespace is the tracker prefix rendered
 * next to titles, so KWB tasks read `KWB-…` and BeanBoss tasks read `BB-…`.
 * Ids without a recognized namespace (server-generated `task-<uuid>`,
 * legacy rows) fall back to the BeanBoss default, preserving old behavior.
 */
const TASK_NAMESPACE_RE = /^task-(kwb|bb)-/i;
const DEFAULT_TASK_PREFIX = "BB";

/** Tracker prefix for a task id: KWB- for `task-kwb-…`, BB- otherwise. */
export function taskKeyPrefix(id: string): string {
  const match = TASK_NAMESPACE_RE.exec(id);
  return match ? match[1].toUpperCase() : DEFAULT_TASK_PREFIX;
}

/** Task display key with the task's own project-namespace prefix. */
export function taskDisplayKey(id: string): string {
  return displayKey(id, taskKeyPrefix(id));
}
