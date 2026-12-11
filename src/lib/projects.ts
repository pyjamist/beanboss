import { syncDerivedProgress } from "./derived-progress";
import type { Project, Task } from "./types";

/**
 * Recompute completion for projects that have at least one linked task.
 * See syncDerivedProgress for the exact rule (manual progress is kept for
 * projects without linked tasks).
 */
export function syncProjectProgress(projects: Project[], tasks: Task[]): Project[] {
  return syncDerivedProgress(projects, tasks, "projectId");
}