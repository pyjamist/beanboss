import { describe, expect, it } from "vitest";
import { syncDerivedProgress } from "./derived-progress";
import { syncProjectProgress } from "./projects";
import { syncStoryProgress } from "./stories";
import type { Project, Story, Task } from "./types";

const NOW = "2026-11-22T12:00:00Z";

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: "project-a",
    name: "P",
    description: "",
    status: "active",
    progress: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function story(overrides: Partial<Story> = {}): Story {
  return {
    id: "story-a",
    name: "S",
    description: "",
    progress: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-a",
    title: "A",
    description: "",
    projectId: "project-a",
    assigneeId: "member-a",
    storyId: "story-a",
    parentId: null,
    dependsOn: [],
    labelIds: [],
    status: "todo",
    priority: "high",
    dueDate: "2026-12-01",
    createdAt: NOW,
    updatedAt: NOW,
    statusChangedAt: NOW,
    estimatedEffortHours: 8,
    ...overrides,
  };
}

describe("syncDerivedProgress", () => {
  it("derives progress as the share of linked tasks that are Done", () => {
    const [result] = syncProjectProgress(
      [project()],
      [task({ id: "task-b", status: "done" }), task({ id: "task-c" })],
    );
    expect(result.progress).toBe(50);
  });

  it("rounds to the nearest percent", () => {
    const done = task({ id: "task-b", status: "done" });
    const open = task({ id: "task-c" });
    const open2 = task({ id: "task-d" });
    expect(syncProjectProgress([project()], [done, open, open2])[0].progress).toBe(33);
    expect(
      syncProjectProgress([project()], [done, task({ id: "task-c", status: "done" }), open2])[0]
        .progress,
    ).toBe(67);
  });

  it("reports 100 when every linked task is Done", () => {
    const [result] = syncStoryProgress(
      [story()],
      [
        task({ storyId: "story-a", status: "done" }),
        task({ id: "task-b", storyId: "story-a", status: "done" }),
      ],
    );
    expect(result.progress).toBe(100);
  });

  it("keeps manual progress for entities without linked tasks", () => {
    const [result] = syncProjectProgress([project({ progress: 42 })], [task({ projectId: "project-b" })]);
    expect(result.progress).toBe(42);
  });

  it("returns the input array unchanged when nothing moved", () => {
    const input = [project({ progress: 42 })];
    expect(syncProjectProgress(input, [])).toBe(input);
    // also unchanged when the derived value already matches the stored one
    const same = [project({ progress: 50 })];
    const tasks = [task({ id: "task-b", status: "done" }), task({ id: "task-c" })];
    expect(syncProjectProgress(same, tasks)).toBe(same);
    expect(syncProjectProgress(same, tasks)[0]).toBe(same[0]);
  });

  it("only replaces the entities that changed", () => {
    const changed = project();
    const untouched = project({ id: "project-b", name: "B", progress: 10 });
    const result = syncProjectProgress([changed, untouched], [task({ id: "task-b", status: "done" })]);
    expect(result[0]).not.toBe(changed);
    expect(result[1]).toBe(untouched);
    expect(result[0].updatedAt).not.toBe(NOW);
  });

  it("scopes by the right reference key", () => {
    const [projectResult] = syncProjectProgress(
      [project()],
      [task({ projectId: "project-b", storyId: "story-a", status: "done" })],
    );
    expect(projectResult.progress).toBe(0); // a story-linked task never counts toward a project
    const [storyResult] = syncStoryProgress(
      [story({ progress: 10 })],
      [task({ projectId: "project-a", storyId: "story-b", status: "done" })],
    );
    expect(storyResult.progress).toBe(10); // a project-linked task never counts toward a story
  });

  it("ignores tasks whose reference points at a missing entity", () => {
    const [result] = syncProjectProgress(
      [project()],
      [task({ projectId: "project-ghost", status: "done" })],
    );
    expect(result.progress).toBe(0);
  });

  it("handles empty inputs without crashing", () => {
    const entities = [project()];
    expect(syncDerivedProgress(entities, [], "projectId")).toBe(entities);
    expect(syncDerivedProgress([], [task()], "projectId")).toEqual([]);
  });
});
