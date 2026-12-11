import { describe, expect, it } from "vitest";
import type { ActivityEvent, Project, Story, Task, TaskComment } from "./types";
import {
  capabilities,
  applyAuthScope,
  canChangeRole,
  canCreateTask,
  canDeleteLabel,
  canDeleteTask,
  canEditTask,
  canManageWorkspace,
  canWriteComment,
  canWriteEntities,
  projectsContainingTasks,
  scopeActivityToMember,
  scopeTasksToMember,
} from "./auth-scope";

const TS = "2026-06-01T00:00:00Z";

function task(overrides: Partial<Task> & Pick<Task, "id">): Task {
  return {
    title: "Task",
    description: "",
    status: "todo",
    priority: "medium",
    assigneeId: "member-1",
    projectId: "project-a",
    storyId: "story-a",
    parentId: null,
    dueDate: "2026-06-15",
    dependsOn: [],
    labelIds: [],
    createdAt: TS,
    updatedAt: TS,
    statusChangedAt: TS,
    estimatedEffortHours: 8,
    ...overrides,
  };
}

function project(id: string): Project {
  return {
    id,
    name: `Project ${id}`,
    description: "",
    status: "active",
    progress: 0,
    createdAt: TS,
    updatedAt: TS,
  };
}

function story(id: string): Story {
  return {
    id,
    name: `Story ${id}`,
    description: "",
    progress: 0,
    createdAt: TS,
    updatedAt: TS,
  };
}

function event(entityType: string, entityId: string | null): ActivityEvent {
  return {
    id: `act-${entityType}-${entityId ?? "null"}`,
    type: "task_updated",
    entityType: entityType as ActivityEvent["entityType"],
    entityId,
    entityLabel: entityId,
    message: "something happened",
    timestamp: TS,
  };
}

function comment(authorId: string | null): TaskComment {
  return {
    id: "comment-1",
    taskId: "task-a",
    authorId,
    body: "hi",
    createdAt: TS,
    updatedAt: TS,
  };
}

const MY = "member-me";
const OTHER = "member-other";

describe("applyAuthScope — the Manager view is untouched", () => {
  const input = {
    role: "manager" as const,
    myMemberId: MY,
    tasks: [task({ id: "t1", assigneeId: MY }), task({ id: "t2", assigneeId: OTHER })],
    projects: [project("project-a"), project("project-b")],
    stories: [story("story-a")],
    activity: [event("task", "t1"), event("project", "project-b")],
  };

  it("returns the inputs unchanged (referentially) for a Manager", () => {
    const out = applyAuthScope(input);
    expect(out.scoped).toBe(false);
    expect(out.tasks).toBe(input.tasks);
    expect(out.projects).toBe(input.projects);
    expect(out.activity).toBe(input.activity);
  });

  it("returns the inputs unchanged when the role is unresolved", () => {
    const out = applyAuthScope({ ...input, role: null });
    expect(out.scoped).toBe(false);
    expect(out.tasks).toBe(input.tasks);
  });

  it("returns the inputs unchanged for a Developer with no Member id", () => {
    const out = applyAuthScope({ ...input, role: "developer", myMemberId: null });
    expect(out.scoped).toBe(false);
    expect(out.tasks).toBe(input.tasks);
  });
});

describe("applyAuthScope — the Developer Dashboard (§10)", () => {
  const tasks = [
    task({ id: "mine-1", assigneeId: MY, projectId: "project-a", storyId: "story-a" }),
    task({ id: "mine-2", assigneeId: MY, projectId: "project-c", storyId: "story-b" }),
    task({ id: "theirs", assigneeId: OTHER, projectId: "project-b", storyId: "story-a" }),
    task({ id: "unassigned", assigneeId: null, projectId: "project-b", storyId: "story-a" }),
  ];
  const projects = [
    project("project-a"),
    project("project-b"),
    project("project-c"),
    project("project-empty"),
  ];
  const stories = [story("story-a"), story("story-b"), story("story-unrelated")];
  const activity = [
    event("task", "mine-1"),
    event("task", "theirs"),
    event("task", "unassigned"),
    event("project", "project-a"),
    event("project", "project-b"),
    event("story", "story-a"),
    event("story", "story-unrelated"),
    event("team", null),
  ];
  const out = applyAuthScope({
    role: "developer",
    myMemberId: MY,
    tasks,
    projects,
    stories,
    activity,
  });

  it("flags the scope as applied", () => {
    expect(out.scoped).toBe(true);
  });

  it("keeps only the tasks assigned to the member", () => {
    expect(out.tasks.map((t) => t.id)).toEqual(["mine-1", "mine-2"]);
  });

  it("keeps only the projects those tasks live in", () => {
    expect(out.projects.map((p) => p.id)).toEqual(["project-a", "project-c"]);
  });

  it("scopes activity to their tasks, their projects and the stories they reference", () => {
    expect(out.activity.map((e) => e.entityId)).toEqual(["mine-1", "project-a", "story-a"]);
  });

  it("puts an Unassigned task in nobody's scope", () => {
    expect(scopeTasksToMember(tasks, MY).some((t) => t.id === "unassigned")).toBe(false);
    expect(scopeTasksToMember(tasks, OTHER).map((t) => t.id)).toEqual(["theirs"]);
  });

  it("scopes to nothing when there is no member id", () => {
    expect(scopeTasksToMember(tasks, null)).toEqual([]);
    expect(
      applyAuthScope({
        role: "developer",
        myMemberId: null,
        tasks,
        projects,
        stories,
        activity,
      }).scoped,
    ).toBe(false);
  });
});

describe("the scope helpers on their own", () => {
  it("projectsContainingTasks is empty when no task is given", () => {
    expect(projectsContainingTasks([], [project("project-a")])).toEqual([]);
  });

  it("scopeActivityToMember drops events with no entity and unrelated ones", () => {
    const tasks = [task({ id: "t1", projectId: "p1", storyId: "s1" })];
    const scoped = scopeActivityToMember(
      [
        event("task", "t1"), event("task", "t2"), event("team", null),
        event("story", "s1"), event("project", "p1"), event("story", "s2"),
      ],
      tasks,
      [project("p1")],
      [story("s1"), story("s2")],
    );
    expect(scoped.map((e) => e.entityId).sort()).toEqual(["p1", "s1", "t1"]);
  });
});

describe("the affordance mirror (§6)", () => {
  it("entity writes and task deletes are Manager-only", () => {
    expect(canWriteEntities("manager")).toBe(true);
    expect(canWriteEntities("developer")).toBe(false);
    expect(canWriteEntities(null)).toBe(false);
    expect(canDeleteTask("manager")).toBe(true);
    expect(canDeleteTask("developer")).toBe(false);
  });

  it("task creation is open to both roles (and to nobody unresolved)", () => {
    expect(canCreateTask("manager")).toBe(true);
    expect(canCreateTask("developer")).toBe(true);
    expect(canCreateTask(null)).toBe(false);
  });

  it("task editing: Manager any, Developer own only, Unassigned Manager-only", () => {
    const mine = { assigneeId: MY };
    const theirs = { assigneeId: OTHER };
    const unassigned = { assigneeId: null };
    expect(canEditTask("manager", MY, theirs)).toBe(true);
    expect(canEditTask("manager", MY, unassigned)).toBe(true);
    expect(canEditTask("developer", MY, mine)).toBe(true);
    expect(canEditTask("developer", MY, theirs)).toBe(false);
    expect(canEditTask("developer", MY, unassigned)).toBe(false);
    // No member id means no own-task: everything is out of reach.
    expect(canEditTask("developer", null, mine)).toBe(false);
    expect(canEditTask(null, MY, mine)).toBe(false);
  });

  it("comments: own-or-Manager to change", () => {
    expect(canWriteComment("manager", MY, comment(OTHER))).toBe(true);
    expect(canWriteComment("developer", MY, comment(MY))).toBe(true);
    expect(canWriteComment("developer", MY, comment(OTHER))).toBe(false);
    // An authorless (system) comment is nobody's to change.
    expect(canWriteComment("developer", MY, comment(null))).toBe(false);
    expect(canWriteComment("manager", MY, comment(null))).toBe(true);
  });

  it("labels, the workspace assignee and backups follow the Manager column", () => {
    expect(canDeleteLabel("manager")).toBe(true);
    expect(canDeleteLabel("developer")).toBe(false);
    expect(canManageWorkspace("manager")).toBe(true);
    expect(canManageWorkspace("developer")).toBe(false);
  });

  it("role changes are Manager-only and never self (flagged #9)", () => {
    expect(canChangeRole("manager", MY, OTHER)).toBe(true);
    expect(canChangeRole("manager", MY, MY)).toBe(false);
    expect(canChangeRole("developer", MY, OTHER)).toBe(false);
    expect(canChangeRole(null, MY, OTHER)).toBe(false);
  });
});

/**
 * §6.1: the bundle the views actually consume (`useCapabilities()` wraps this
 * pure factory). These pin the BUNDLE's shape - that every field is wired to
 * the predicate it names, for both roles and for the unresolved (anonymous /
 * mid-bootstrap) state, where nothing is granted.
 */
describe("the capability bundle (§6.1)", () => {
  it("a Manager gets every write and no self role change", () => {
    const caps = capabilities("manager", MY);
    expect(caps.role).toBe("manager");
    expect(caps.myMemberId).toBe(MY);
    expect(caps.writeEntities).toBe(true);
    expect(caps.deleteTask).toBe(true);
    expect(caps.createTask).toBe(true);
    expect(caps.deleteLabel).toBe(true);
    expect(caps.manageWorkspace).toBe(true);
    expect(caps.editTask({ assigneeId: OTHER })).toBe(true);
    expect(caps.editTask({ assigneeId: null })).toBe(true);
    expect(caps.writeComment(comment(OTHER))).toBe(true);
    expect(caps.changeRole(OTHER)).toBe(true);
    expect(caps.changeRole(MY)).toBe(false);
  });

  it("a Developer keeps creation, loses every entity write and every delete", () => {
    const caps = capabilities("developer", MY);
    expect(caps.writeEntities).toBe(false);
    expect(caps.deleteTask).toBe(false);
    expect(caps.deleteLabel).toBe(false);
    expect(caps.manageWorkspace).toBe(false);
    // Task creation stays open to both roles (§6).
    expect(caps.createTask).toBe(true);
    // Editing is own-assignee only; Unassigned is Manager-only.
    expect(caps.editTask({ assigneeId: MY })).toBe(true);
    expect(caps.editTask({ assigneeId: OTHER })).toBe(false);
    expect(caps.editTask({ assigneeId: null })).toBe(false);
    // Comments: own only.
    expect(caps.writeComment(comment(MY))).toBe(true);
    expect(caps.writeComment(comment(OTHER))).toBe(false);
    expect(caps.changeRole(OTHER)).toBe(false);
  });

  it("an unresolved role grants nothing (anonymous / mid-bootstrap)", () => {
    const caps = capabilities(null, null);
    expect(caps.role).toBeNull();
    expect(caps.myMemberId).toBeNull();
    expect(caps.writeEntities).toBe(false);
    expect(caps.deleteTask).toBe(false);
    expect(caps.createTask).toBe(false);
    expect(caps.deleteLabel).toBe(false);
    expect(caps.manageWorkspace).toBe(false);
    expect(caps.editTask({ assigneeId: MY })).toBe(false);
    expect(caps.writeComment(comment(MY))).toBe(false);
    expect(caps.changeRole(OTHER)).toBe(false);
  });

  it("a Developer with no Member id has no own-task either", () => {
    const caps = capabilities("developer", null);
    expect(caps.editTask({ assigneeId: null })).toBe(false);
    expect(caps.writeComment(comment(null))).toBe(false);
  });
});