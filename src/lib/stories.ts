import { syncDerivedProgress } from "./derived-progress";
import type { Story, Task } from "./types";

/**
 * Recompute completion for stories that have at least one linked task.
 * See syncDerivedProgress for the exact rule (manual progress is kept for
 * stories without linked tasks).
 */
export function syncStoryProgress(stories: Story[], tasks: Task[]): Story[] {
  return syncDerivedProgress(stories, tasks, "storyId");
}