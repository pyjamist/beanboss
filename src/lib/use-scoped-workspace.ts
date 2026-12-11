"use client";

import { useMemo } from "react";

import type { ActivityEvent, Project, Story, Task } from "./types";

interface ScopedWorkspaceArgs {
  tasks: Task[];
  projects: Project[];
  stories: Story[];
  activity: ActivityEvent[];
  selectedProjectId: string;
}

interface ScopedWorkspace {
  /** The project selected in the side nav, or null for "all". */
  activeProject: Project | null;
  scopedTasks: Task[];
  scopedActivity: ActivityEvent[];
  scopedStories: Story[];
  scopedStoryTaskCounts: Map<string, number>;
  memberTaskCounts: Map<string, number>;
}

/**
 * Project-context derivation (moved verbatim from dashboard.tsx, E1.1).
 * When a project is selected, the Dashboard, Stories, Tasks, and Kanban
 * views reflect only that project's context; Projects and People stay
 * global.
 */
export function useScopedWorkspace({
  tasks,
  projects,
  stories,
  activity,
  selectedProjectId,
}: ScopedWorkspaceArgs): ScopedWorkspace {
  const activeProject = useMemo(
    () =>
      selectedProjectId === "all"
        ? null
        : (projects.find((project) => project.id === selectedProjectId) ?? null),
    [projects, selectedProjectId],
  );
  const scopedTasks = useMemo(
    () =>
      activeProject === null ? tasks : tasks.filter((task) => task.projectId === activeProject.id),
    [tasks, activeProject],
  );
  const scopedStories = useMemo(
    () =>
      activeProject === null
        ? stories
        : stories.filter((story) => scopedTasks.some((task) => task.storyId === story.id)),
    [stories, activeProject, scopedTasks],
  );
  // Project-scoped activity (E6.2 / D6): entityId-based, not title-text. The
  // in-scope entity set is the project itself, its tasks, and the stories its
  // tasks reference - an event belongs to the project when it names one of
  // those entities. (The old text match on quoted titles was fragile: it broke
  // on renamed tasks and title collisions.)
  const scopedActivity = useMemo(() => {
    if (activeProject === null) return activity;
    const related = new Set<string>([activeProject.id]);
    for (const task of scopedTasks) related.add(task.id);
    for (const story of scopedStories) related.add(story.id);
    return activity.filter(
      (event) => event.entityId !== null && related.has(event.entityId),
    );
  }, [activity, activeProject, scopedTasks, scopedStories]);
  const scopedStoryTaskCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of scopedTasks) {
      if (task.storyId === null) continue;
      counts.set(task.storyId, (counts.get(task.storyId) ?? 0) + 1);
    }
    return counts;
  }, [scopedTasks]);

  const memberTaskCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (task.assigneeId === null) continue;
      counts.set(task.assigneeId, (counts.get(task.assigneeId) ?? 0) + 1);
    }
    return counts;
  }, [tasks]);

  return {
    activeProject,
    scopedTasks,
    scopedActivity,
    scopedStories,
    scopedStoryTaskCounts,
    memberTaskCounts,
  };
}