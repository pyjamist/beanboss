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
