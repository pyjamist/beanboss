import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/lib/api";
import type { WorkspaceSnapshot } from "@/lib/api";
import {
  applyAccounts,
  applyServerSnapshot,
  getAccountsSnapshot,
  getProjectsSnapshot,
  getReactionsSnapshot,
  getServerAccountsSnapshot,
  getStoriesSnapshot,
  getTasksSnapshot,
  getCommentsSnapshot,
  getLabelsSnapshot,
  getMembersSnapshot,
  getTeamsSnapshot,
  getWorkspaceSnapshot,
  loadAccounts,
  removeCommentCascade,
  removeLabelCascade,
  removeMember,
  removeProject,
  removeReaction,
  removeStory,
  removeTaskCascade,
  removeTeam,
  requestWorkspaceSync,
  subscribe,
  upsertComment,
  upsertLabel,
  upsertMember,
  upsertProject,
  upsertReaction,
  upsertStory,
  upsertTask,
  upsertTeam,
  upsertWorkspace,
} from "./store";
import type {
  Account,
  CommentReaction,
  Label,
  Member,
  Project,
  Story,
  Task,
  TaskComment,
  Team,
  Workspace,
} from "./types";

/**
 * The convergence tests (E38.1) drive `requestWorkspaceSync` with a
 * controllable `loadWorkspace`. The mock keeps every other export of the
 * api module intact (store.ts also uses ApiError / API_BASE / the rest of
 * the api object); the default implementation returns an empty snapshot so
 * the granular-op tests above are unaffected.
 */
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      loadWorkspace: vi.fn(async () => ({
        teams: [],
        members: [],
        projects: [],
        stories: [],
        labels: [],
        tasks: [],
        taskComments: [],
        commentReactions: [],
        activities: [],
      })),
      // E39.7: the accounts ride the same convergence path as the workspace.
      // Mocked so the suite stays offline (the real client would fetch).
      listAccounts: vi.fn(async () => []),
    },
  };
});

const NOW = "2026-12-05T12:00:00Z";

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

function team(overrides: Partial<Team> = {}): Team {
  return {
    id: "team-a",
    name: "T",
    description: "",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function member(overrides: Partial<Member> = {}): Member {
  return {
    id: "member-a",
    name: "O",
    teamIds: ["team-a"],
    role: "developer",
    accountId: null,
    capacityHoursPerDay: 8,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function label(overrides: Partial<Label> = {}): Label {
  return { id: "label-a", name: "L", color: "#333333", ...overrides };
}

function comment(overrides: Partial<TaskComment> = {}): TaskComment {
  return {
    id: "comment-a",
    taskId: "task-a",
    authorId: "member-a",
    body: "hi",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function reaction(overrides: Partial<CommentReaction> = {}): CommentReaction {
  return {
    id: "reaction-a",
    commentId: "comment-a",
    authorId: "member-a",
    emoji: "👍",
    createdAt: NOW,
    ...overrides,
  };
}

/** Seed the module snapshot from a partial document (empty collections by default). */
function seed(overrides: Partial<Record<string, unknown>> = {}): void {
  applyServerSnapshot({
    workspace: { id: "workspace-a", name: "WS", assigneeMemberId: null, createdAt: NOW, updatedAt: NOW },
    teams: [],
    members: [],
    projects: [],
    stories: [],
    labels: [],
    tasks: [],
    taskComments: [],
    commentReactions: [],
    activities: [],
    ...overrides,
  } as Parameters<typeof applyServerSnapshot>[0]);
}

beforeEach(() => {
  seed();
});

describe("store: granular instant apply (E21.1)", () => {
  it("upsertTask appends a new task", () => {
    expect(getTasksSnapshot()).toHaveLength(0);
    upsertTask(task());
    expect(getTasksSnapshot()).toHaveLength(1);
    expect(getTasksSnapshot()[0].id).toBe("task-a");
  });

  it("upsertTask replaces an existing task by id", () => {
    seed({ tasks: [task()] });
    upsertTask(task({ title: "A2", status: "done" }));
    const list = getTasksSnapshot();
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("A2");
    expect(list[0].status).toBe("done");
  });

  it("removeTaskCascade removes the task, its comments, and those comments' reactions", () => {
    seed({
      tasks: [task(), task({ id: "task-b" })],
      taskComments: [comment(), comment({ id: "comment-b", taskId: "task-b" })],
      commentReactions: [reaction(), reaction({ id: "reaction-b", commentId: "comment-b" })],
    });
    removeTaskCascade("task-a");
    expect(getTasksSnapshot().map((t) => t.id)).toEqual(["task-b"]);
    // task-a's comment + its reaction are gone; task-b's are untouched.
    expect(getCommentsSnapshot().map((c) => c.id)).toEqual(["comment-b"]);
    expect(getReactionsSnapshot().map((r) => r.id)).toEqual(["reaction-b"]);
  });

  it("removeTaskCascade leaves tasks without comments intact", () => {
    seed({ tasks: [task(), task({ id: "task-b" })] });
    removeTaskCascade("task-a");
    expect(getTasksSnapshot()).toHaveLength(1);
    expect(getCommentsSnapshot()).toHaveLength(0);
    expect(getReactionsSnapshot()).toHaveLength(0);
  });

  it("removeLabelCascade strips the label id from linked tasks' labelIds", () => {
    seed({
      labels: [label(), label({ id: "label-b" })],
      tasks: [
        task({ labelIds: ["label-a", "label-b"] }),
        task({ id: "task-b", labelIds: ["label-a"] }),
      ],
    });
    removeLabelCascade("label-a");
    expect(getLabelsSnapshot().map((l) => l.id)).toEqual(["label-b"]);
    const [a, b] = getTasksSnapshot();
    expect(a.labelIds).toEqual(["label-b"]);
    expect(b.labelIds).toEqual([]);
  });

  it("removeLabelCascade is a no-op on tasks that do not reference the label", () => {
    seed({ labels: [label()], tasks: [task({ labelIds: ["label-b"] })] });
    removeLabelCascade("label-a");
    expect(getLabelsSnapshot()).toHaveLength(0);
    expect(getTasksSnapshot()[0].labelIds).toEqual(["label-b"]);
  });

  it("removeCommentCascade removes the comment and its reactions", () => {
    seed({
      taskComments: [comment(), comment({ id: "comment-b" })],
      commentReactions: [reaction(), reaction({ id: "reaction-b", commentId: "comment-b" })],
    });
    removeCommentCascade("comment-a");
    expect(getCommentsSnapshot().map((c) => c.id)).toEqual(["comment-b"]);
    expect(getReactionsSnapshot().map((r) => r.id)).toEqual(["reaction-b"]);
  });

  it("upsertComment appends and replaces by id", () => {
    seed({ taskComments: [comment()] });
    upsertComment(comment({ body: "edited" }));
    expect(getCommentsSnapshot()).toHaveLength(1);
    expect(getCommentsSnapshot()[0].body).toBe("edited");
    upsertComment(comment({ id: "comment-b" }));
    expect(getCommentsSnapshot()).toHaveLength(2);
  });

  it("upsertReaction appends and removeReaction removes by id", () => {
    seed({ commentReactions: [reaction()] });
    upsertReaction(reaction({ id: "reaction-b" }));
    expect(getReactionsSnapshot()).toHaveLength(2);
    removeReaction("reaction-a");
    expect(getReactionsSnapshot().map((r) => r.id)).toEqual(["reaction-b"]);
  });

  it("upsertProject replaces by id and removeProject removes it", () => {
    seed({ projects: [project()] });
    upsertProject(project({ name: "P2" }));
    expect(getProjectsSnapshot()).toHaveLength(1);
    expect(getProjectsSnapshot()[0].name).toBe("P2");
    removeProject("project-a");
    expect(getProjectsSnapshot()).toHaveLength(0);
  });

  it("story / team / member upsert and remove behave like project", () => {
    seed({ stories: [story()], teams: [team()], members: [member()] });
    upsertStory(story({ name: "S2" }));
    expect(getStoriesSnapshot()[0].name).toBe("S2");
    removeStory("story-a");
    expect(getStoriesSnapshot()).toHaveLength(0);

    upsertTeam(team({ name: "T2" }));
    expect(getTeamsSnapshot()[0].name).toBe("T2");
    removeTeam("team-a");
    expect(getTeamsSnapshot()).toHaveLength(0);

    upsertMember(member({ name: "O2" }));
    expect(getMembersSnapshot()[0].name).toBe("O2");
    removeMember("member-a");
    expect(getMembersSnapshot()).toHaveLength(0);
  });

  it("upsertLabel appends a new label", () => {
    upsertLabel(label({ id: "label-x" }));
    expect(getLabelsSnapshot().map((l) => l.id)).toEqual(["label-x"]);
  });

  it("every granular op emits exactly one change notification", () => {
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);
    upsertTask(task());
    removeTaskCascade("task-a");
    upsertProject(project());
    removeProject("project-a");
    upsertLabel(label());
    removeLabelCascade("label-a");
    upsertComment(comment());
    removeCommentCascade("comment-a");
    upsertReaction(reaction());
    removeReaction("reaction-a");
    unsubscribe();
    expect(listener).toHaveBeenCalledTimes(10);
  });

  it("removing an unknown id leaves the collection unchanged", () => {
    seed({ tasks: [task()], projects: [project()] });
    removeTaskCascade("nope");
    removeProject("nope");
    removeReaction("nope");
    expect(getTasksSnapshot()).toHaveLength(1);
    expect(getProjectsSnapshot()).toHaveLength(1);
    expect(getReactionsSnapshot()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Serialized workspace convergence (E38.1)
//
// The bug these pin: three uncoordinated writers (the granular mutation echo,
// the post-mutation refresh, the SSE resync) applied full snapshots
// last-arriver-wins, and a failed resync was swallowed - one transient
// GET /workspace failure (or a half-open SSE connection) left every view
// showing stale data until a manual reload. The store now funnels every
// convergence trigger through one serialized, in-order, retrying worker.
// ---------------------------------------------------------------------------

describe("store: serialized workspace convergence (E38.1)", () => {
  const loadWorkspace = vi.mocked(api.loadWorkspace);

  function snapshot(tasks: Task[]): WorkspaceSnapshot {
    return {
      workspace: { id: "workspace-a", name: "WS", assigneeMemberId: null, createdAt: NOW, updatedAt: NOW },
      teams: [],
      members: [],
      projects: [],
      stories: [],
      labels: [],
      tasks,
      taskComments: [],
      commentReactions: [],
      activities: [],
    };
  }

  /** A manually resolved promise - the test controls when each load lands. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  /** Let the worker's microtask chain run (real timers). */
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    loadWorkspace.mockReset();
    loadWorkspace.mockImplementation(async () => snapshot([]));
  });

  it("collapses triggers during an in-flight load into exactly one follow-up", async () => {
    const gates = [deferred<WorkspaceSnapshot>(), deferred<WorkspaceSnapshot>()];
    loadWorkspace.mockImplementationOnce(() => gates[0].promise);
    loadWorkspace.mockImplementationOnce(() => gates[1].promise);

    requestWorkspaceSync(); // starts load #1
    requestWorkspaceSync(); // pending
    requestWorkspaceSync(); // pending — still exactly one fetch in flight
    expect(loadWorkspace).toHaveBeenCalledTimes(1);

    gates[0].resolve(snapshot([task({ title: "A1" })]));
    await tick();
    // The queued follow-up ran exactly once (not once per trigger), and the
    // first snapshot was applied.
    expect(loadWorkspace).toHaveBeenCalledTimes(2);
    expect(getTasksSnapshot()).toHaveLength(1);

    gates[1].resolve(snapshot([task({ title: "B1" }), task({ id: "task-b", title: "B2" })]));
    await tick();
    // No trigger was lost: the follow-up's (newer) snapshot is the state.
    expect(getTasksSnapshot()).toHaveLength(2);
  });

  it("never applies an older load after a newer one (serialized, in order)", async () => {
    const first = deferred<WorkspaceSnapshot>();
    const second = deferred<WorkspaceSnapshot>();
    loadWorkspace.mockImplementationOnce(() => first.promise); // the OLDER snapshot
    loadWorkspace.mockImplementationOnce(() => second.promise); // the NEWER one

    requestWorkspaceSync(); // load #1 — issued first, resolves last
    requestWorkspaceSync(); // queues the follow-up
    second.resolve(snapshot([task({ id: "task-new", title: "new" })]));
    first.resolve(snapshot([task({ id: "task-old", title: "old" })]));
    await tick();

    // #1 (older) applied first, then #2 (newer): the final state is the
    // latest issued load - an older snapshot can never land last and roll
    // the UI back to stale data.
    expect(loadWorkspace).toHaveBeenCalledTimes(2);
    expect(getTasksSnapshot().map((t) => t.id)).toEqual(["task-new"]);
  });

  it("retries a failed load with capped backoff and converges", async () => {
    vi.useFakeTimers();
    try {
      loadWorkspace
        .mockRejectedValueOnce(new ApiError("boom", 0))
        .mockImplementationOnce(async () => snapshot([task({ id: "task-b", title: "B" })]));

      requestWorkspaceSync();
      await vi.advanceTimersByTimeAsync(0); // load #1 fails
      expect(loadWorkspace).toHaveBeenCalledTimes(1);
      expect(getTasksSnapshot()).toHaveLength(0); // nothing applied

      await vi.advanceTimersByTimeAsync(999); // the 1s retry has not fired
      expect(loadWorkspace).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1); // the retry fires
      expect(loadWorkspace).toHaveBeenCalledTimes(2);
      expect(getTasksSnapshot().map((t) => t.id)).toEqual(["task-b"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a new trigger cancels the pending retry and syncs immediately", async () => {
    vi.useFakeTimers();
    try {
      loadWorkspace
        .mockRejectedValueOnce(new ApiError("boom", 0))
        .mockImplementationOnce(async () => snapshot([task({ id: "task-b", title: "B" })]));

      requestWorkspaceSync();
      await vi.advanceTimersByTimeAsync(0); // fails; the retry is scheduled
      expect(loadWorkspace).toHaveBeenCalledTimes(1);

      requestWorkspaceSync(); // the next SSE event / mutation / focus
      await vi.advanceTimersByTimeAsync(0);
      expect(loadWorkspace).toHaveBeenCalledTimes(2); // synced now, not at +1s
      expect(getTasksSnapshot().map((t) => t.id)).toEqual(["task-b"]);

      await vi.advanceTimersByTimeAsync(5000); // the old retry must not fire again
      expect(loadWorkspace).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * E39.7: the login accounts and the workspace root block. Accounts are NOT
 * part of the workspace document (they are auth-domain rows carrying password
 * hashes), so they have their own apply/load path that rides the same
 * convergence triggers - and a failure there must never look like a failed
 * workspace load.
 */
describe("store: accounts + workspace (E39.7)", () => {
  function account(overrides: Partial<Account> = {}): Account {
    return {
      id: "account-a",
      login: "bean.boss",
      displayName: "Bean Boss",
      email: null,
      ...overrides,
    };
  }

  function workspace(overrides: Partial<Workspace> = {}): Workspace {
    return {
      id: "workspace-a",
      name: "WS",
      assigneeMemberId: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...overrides,
    };
  }

  it("applyAccounts replaces the collection and notifies once", () => {
    let notifications = 0;
    const unsubscribe = subscribe(() => {
      notifications += 1;
    });
    try {
      applyAccounts([account(), account({ id: "account-b", login: "maya.chen" })]);
      expect(getAccountsSnapshot().map((a) => a.login)).toEqual(["bean.boss", "maya.chen"]);
      expect(notifications).toBe(1);

      applyAccounts([]);
      expect(getAccountsSnapshot()).toHaveLength(0);
      expect(notifications).toBe(2);
    } finally {
      unsubscribe();
    }
  });

  it("the server accounts snapshot is referentially stable", () => {
    // useSyncExternalStore requires it: a fresh [] per call would loop.
    expect(getServerAccountsSnapshot()).toBe(getServerAccountsSnapshot());
    expect(getServerAccountsSnapshot()).toHaveLength(0);
  });

  it("a workspace snapshot does not clobber the accounts", () => {
    applyAccounts([account()]);
    seed({ tasks: [task()] });
    expect(getAccountsSnapshot().map((a) => a.id)).toEqual(["account-a"]);
    expect(getTasksSnapshot().map((t) => t.id)).toEqual(["task-a"]);
  });

  it("loadAccounts applies the fetched list", async () => {
    await loadAccounts();
    expect(getAccountsSnapshot()).toHaveLength(0); // the mock answers []
  });

  it("loadAccounts swallows a failure — the workspace is already on screen", async () => {
    applyAccounts([account()]);
    const listAccounts = vi
      .spyOn(api, "listAccounts")
      .mockRejectedValueOnce(new ApiError("boom", 500));
    try {
      await expect(loadAccounts()).resolves.toBeUndefined();
      expect(getAccountsSnapshot().map((a) => a.id)).toEqual(["account-a"]);
    } finally {
      listAccounts.mockRestore();
    }
  });

  it("upsertWorkspace replaces the root block (the §8 assignee paint-ahead)", () => {
    let notifications = 0;
    const unsubscribe = subscribe(() => {
      notifications += 1;
    });
    try {
      upsertWorkspace(workspace({ assigneeMemberId: "member-a" }));
      expect(getWorkspaceSnapshot().assigneeMemberId).toBe("member-a");
      expect(notifications).toBe(1);
      // The collections are untouched by a workspace-only write.
      expect(getTasksSnapshot()).toHaveLength(0);
    } finally {
      unsubscribe();
    }
  });
});

