import type { Task } from "./types";

type ProgressEntity = { id: string; progress: number; updatedAt: string };

/**
 * Recompute completion for projects or stories that have at least one linked
 * task: progress becomes the percentage of linked tasks that are Done.
 * Entities without linked tasks keep their stored (manual) progress. Returns
 * the input array unchanged when nothing moved, so callers can skip writes.
 */
export function syncDerivedProgress<T extends ProgressEntity>(
  entities: T[],
  tasks: Task[],
  taskRefKey: "projectId" | "storyId",
): T[] {
  const stats = new Map<string, { total: number; done: number }>();
  for (const task of tasks) {
    const ref = task[taskRefKey];
    if (ref === null) continue;
    const entry = stats.get(ref) ?? { total: 0, done: 0 };
    entry.total += 1;
    if (task.status === "done") entry.done += 1;
    stats.set(ref, entry);
  }
  let changed = false;
  const next = entities.map((entity) => {
    const entry = stats.get(entity.id);
    if (!entry || entry.total === 0) return entity;
    const progress = Math.round((entry.done / entry.total) * 100);
    if (progress === entity.progress) return entity;
    changed = true;
    return { ...entity, progress, updatedAt: new Date().toISOString() };
  });
  return changed ? next : entities;
}