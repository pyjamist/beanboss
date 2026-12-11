"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { api, ApiError } from "./api";
import { getAuthSnapshot, getServerAuthSnapshot, subscribeAuth } from "./auth";
import { createEntityId } from "./ids";
import {
  getReactionsSnapshot,
  getWorkspaceSnapshot,
  initWorkspace,
  requestWorkspaceSync,
  removeCommentCascade,
  removeLabelCascade,
  removeMember,
  removeProject,
  removeReaction,
  removeStory,
  removeTaskCascade,
  removeTeam,
  setSelectedProjectStore,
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
import { canMarkDone } from "./tasks";
import type {
  Label,
  Member,
  MemberInput,
  MemberRole,
  Project,
  ProjectInput,
  ReactionEmoji,
  Story,
  StoryInput,
  Task,
  TaskComment,
  TaskInput,
  TaskPriority,
  TaskStatus,
  Team,
  TeamInput,
} from "./types";

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
}

/** A transient toast message (E6.1): the string is verbatim from the
 *  mutation, the variant picks the icon (success check / error alert). */
export interface Notice {
  message: string;
  variant: "success" | "error";
}

export type { ConfirmState };

const NOTICE_MS = 4000;

interface MutationDeps {
  tasks: Task[];
  members: Member[];
  selectedProjectId: string;
  /** The task currently open in the task form (null while creating). */
  editingTask: Task | null;
  /** Closes the task form after a successful save. */
  onTaskFormSaved: () => void;
}

/**
 * The one mutation path for the whole app (E1.1): every surface (rows,
 * panel, board, palette) calls these handlers, and each handler runs the
 * matching REST call and then re-applies the server's workspace snapshot,
 * so the client can never drift from the service. The REST API (backend/)
 * owns persistence and every business rule - the activity feed, derived
 * progress, dependency checks, and membership. Logic moved verbatim from
 * dashboard.tsx; same API calls, same notice strings, same error handling.
 */
export function useWorkspaceMutations(deps: MutationDeps) {
  const { tasks, members, selectedProjectId, editingTask, onTaskFormSaved } = deps;
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  /**
   * The post-mutation convergence trigger (E38.1): the store's serialized
   * sync worker re-applies the authoritative full snapshot - coalesced,
   * in-order, and retried with capped backoff (see store.ts). It never
   * rejects: a snapshot-load failure must not report a successfully saved
   * mutation as failed - the sync's own retry plus the SSE / online /
   * focus / visibility triggers converge the client either way.
   */
  const refresh = useCallback(() => {
    requestWorkspaceSync();
  }, []);

  /**
   * The one mutation path (E21.1, two-phase writes): run the REST call,
   * apply its response to the store immediately via `onSuccess` (the change
   * paints in the same round trip), then re-apply the authoritative full
   * snapshot via refresh - so the client can never drift from the service
   * and the service-stamped activity feed converges on the same pass.
   */
  const runMutation = useCallback(
    <T>(
      action: () => Promise<T | void>,
      successMessage: string | null = null,
      onSuccess?: (result: T | void) => void,
    ) => {
      action()
        .then((result) => {
          if (onSuccess !== undefined) onSuccess(result);
          return refresh();
        })
        .then(() => {
          if (successMessage !== null) setNotice({ message: successMessage, variant: "success" });
        })
        .catch((error) =>
          setNotice({
            message: error instanceof ApiError ? error.message : "The change could not be saved.",
            variant: "error",
          }),
        );
    },
    [refresh],
  );

  // First load (E39.7): gated on the session. The shell bootstraps /auth/me
  // and renders LoginView until there IS a session; loading the workspace
  // before that would 401 - and the 401 hook would bounce the user straight
  // back to the login screen. Re-runs on every anon->authed transition, and
  // `clearWorkspace` resets the store's one-shot guard so the reload really
  // happens after a sign-out/sign-in cycle.
  const authState = useSyncExternalStore(
    subscribeAuth,
    getAuthSnapshot,
    getServerAuthSnapshot,
  );
  useEffect(() => {
    if (authState.status !== "authed") return;
    initWorkspace().catch((error) =>
      setNotice({
        message: error instanceof ApiError ? error.message : "Could not load the workspace.",
        variant: "error",
      }),
    );
  }, [authState.status]);

  const applyStatus = useCallback(
    (id: string, status: TaskStatus) => {
      const target = tasks.find((task) => task.id === id);
      if (!target || target.status === status) return;
      if (status === "done" && !canMarkDone(target, tasks)) {
        setNotice({
          message: `“${target.title}” is blocked — finish its prerequisites before marking it Done.`,
          variant: "error",
        });
        return;
      }
      runMutation(
        () => api.updateTask({ ...target, status, updatedAt: new Date().toISOString() }),
        null,
        (updated) => {
          if (updated !== undefined) upsertTask(updated);
        },
      );
    },
    [tasks, runMutation, setNotice],
  );

  /**
   * Generic single-field task update for the quick-edit surfaces (row menus,
   * E3 context-panel property rows): same API call and snapshot re-apply as
   * every other path, so activity/progress/dependency rules stay server-owned.
   */
  const updateTask = useCallback(
    (id: string, patch: Partial<Task>) => {
      const target = tasks.find((task) => task.id === id);
      if (!target) return;
      const next = { ...target, ...patch, updatedAt: new Date().toISOString() };
      runMutation(() => api.updateTask(next), null, (updated) => {
        if (updated !== undefined) upsertTask(updated);
      });
    },
    [tasks, runMutation],
  );

  const handleSaveTask = useCallback(
    (input: TaskInput) => {
      if (editingTask) {
        const next = { ...editingTask, ...input, updatedAt: new Date().toISOString() };
        runMutation(
          () => api.updateTask(next),
          `Task “${input.title}” updated.`,
          (updated) => {
            if (updated !== undefined) upsertTask(updated);
          },
        );
      } else {
        const now = new Date().toISOString();
        const newTask: Task = {
          id: createEntityId("task"),
          ...input,
          parentId: null,
          createdAt: now,
          updatedAt: now,
          // Server-owned: the service derives the real value (= createdAt on
          // create); the echo exists to satisfy the wire contract.
          statusChangedAt: now,
        };
        runMutation(
          () => api.createTask(newTask),
          `Task “${input.title}” created.`,
          (created) => {
            if (created !== undefined) upsertTask(created);
          },
        );
      }
      onTaskFormSaved();
    },
    [editingTask, runMutation, onTaskFormSaved],
  );

  /**
   * Create a sub-task under a parent task (E13.2): inherits the parent's
   * project, story, and due date (clamped to today-or-later - the service
   * requires a future due date on new tasks); status is todo. Same single
   * mutation path: REST create + server snapshot re-apply + activity event.
   */
  const createSubTask = useCallback(
    (parent: Task, input: { title: string; assigneeId: string | null; priority: TaskPriority }) => {
      const now = new Date().toISOString();
      const todayIso = now.slice(0, 10);
      const newTask: Task = {
        id: createEntityId("task"),
        title: input.title.trim(),
        description: "",
        status: "todo",
        priority: input.priority,
        dueDate: parent.dueDate >= todayIso ? parent.dueDate : todayIso,
        // E35.1: sub-tasks inherit one workday of estimate (the server's
        // 8h default); the parent's own estimate is intentionally NOT
        // copied (a sub-task is its own, smaller unit of work).
        estimatedEffortHours: 8,
        projectId: parent.projectId,
        assigneeId: input.assigneeId,
        storyId: parent.storyId,
        parentId: parent.id,
        dependsOn: [],
        labelIds: [],
        createdAt: now,
        updatedAt: now,
        statusChangedAt: now,
      };
      runMutation(
        () => api.createTask(newTask),
        `Task “${newTask.title}” created.`,
        (created) => {
          if (created !== undefined) upsertTask(created);
        },
      );
    },
    [runMutation],
  );

  /**
   * Create a task plus its sub-task drafts in one ordered mutation (E11.4,
   * quick-create modal): the parent is created first, then each sub-task
   * referencing it, then the snapshot re-applies once. Sub-tasks inherit the
   * parent's project, story, and due date (clamped to today-or-later - the
   * service requires a future due date on new tasks), are todo, and carry no
   * labels or prerequisites.
   */
  const createTaskWithSubTasks = useCallback(
    (
      input: TaskInput,
      subTasks: { title: string; assigneeId: string | null; priority: TaskPriority }[],
    ) => {
      const now = new Date().toISOString();
      const todayIso = now.slice(0, 10);
      const parent: Task = {
        id: createEntityId("task"),
        ...input,
        parentId: null,
        createdAt: now,
        updatedAt: now,
        statusChangedAt: now,
      };
      const children: Task[] = subTasks.map((sub) => ({
        id: createEntityId("task"),
        title: sub.title.trim(),
        description: "",
        status: "todo",
        priority: sub.priority,
        dueDate: input.dueDate >= todayIso ? input.dueDate : todayIso,
        // E35.1: one workday of estimate per sub-task (the server's default);
        // the parent's estimate is its own, not a per-child figure.
        estimatedEffortHours: 8,
        projectId: input.projectId,
        assigneeId: sub.assigneeId,
        storyId: input.storyId,
        parentId: parent.id,
        dependsOn: [],
        labelIds: [],
        createdAt: now,
        updatedAt: now,
        statusChangedAt: now,
      }));
      runMutation(
        async () => {
          const createdParent = await api.createTask(parent);
          const createdChildren: Task[] = [];
          for (const child of children) createdChildren.push(await api.createTask(child));
          return { createdParent, createdChildren };
        },
        `Task “${parent.title}” created.`,
        (result) => {
          if (result === undefined) return;
          upsertTask(result.createdParent);
          for (const created of result.createdChildren) upsertTask(created);
        },
      );
      onTaskFormSaved();
    },
    [runMutation, onTaskFormSaved],
  );

  const requestDeleteTask = useCallback(
    (task: Task) => {
      const dependents = tasks.filter((item) => item.dependsOn.includes(task.id)).length;
      setConfirmState({
        title: "Delete task",
        message:
          dependents > 0
            ? `Delete “${task.title}”? ${dependents} other ${
                dependents === 1 ? "task loses" : "tasks lose"
              } this prerequisite. This action cannot be undone.`
            : `Delete “${task.title}”? This action cannot be undone.`,
        confirmLabel: "Delete task",
        onConfirm: () => {
          runMutation(
            () => api.deleteTask(task.id),
            `Task “${task.title}” deleted.`,
            () => removeTaskCascade(task.id),
          );
          setConfirmState(null);
        },
      });
    },
    [tasks, runMutation],
  );

  const handleCreateProject = useCallback(
    (input: ProjectInput) => {
      const now = new Date().toISOString();
      const project: Project = {
        id: createEntityId("project"),
        ...input,
        createdAt: now,
        updatedAt: now,
      };
      runMutation(
        () => api.createProject(project),
        `Project “${input.name}” created.`,
        (created) => {
          if (created !== undefined) upsertProject(created);
        },
      );
    },
    [runMutation],
  );

  const handleEditProject = useCallback(
    (project: Project, input: ProjectInput) => {
      const next = { ...project, ...input, updatedAt: new Date().toISOString() };
      runMutation(
        () => api.updateProject(next),
        `Project “${input.name}” updated.`,
        (updated) => {
          if (updated !== undefined) upsertProject(updated);
        },
      );
    },
    [runMutation],
  );

  const requestDeleteProject = useCallback(
    (project: Project) => {
      const linked = tasks.filter((task) => task.projectId === project.id).length;
      setConfirmState({
        title: "Delete project",
        message:
          linked > 0
            ? `Delete “${project.name}”? Its ${linked} linked ${
                linked === 1 ? "task will" : "tasks will"
              } remain, no longer tied to a project.`
            : `Delete “${project.name}”? This action cannot be undone.`,
        confirmLabel: "Delete project",
        onConfirm: () => {
          if (selectedProjectId === project.id) setSelectedProjectStore("all");
          runMutation(
            () => api.deleteProject(project.id),
            `Project “${project.name}” deleted.`,
            () => removeProject(project.id),
          );
          setConfirmState(null);
        },
      });
    },
    [tasks, runMutation, selectedProjectId],
  );

  const handleCreateStory = useCallback(
    (input: StoryInput) => {
      const now = new Date().toISOString();
      const story: Story = {
        id: createEntityId("story"),
        ...input,
        createdAt: now,
        updatedAt: now,
      };
      runMutation(
        () => api.createStory(story),
        `Story “${input.name}” created.`,
        (created) => {
          if (created !== undefined) upsertStory(created);
        },
      );
    },
    [runMutation],
  );

  const handleEditStory = useCallback(
    (story: Story, input: StoryInput) => {
      const next = { ...story, ...input, updatedAt: new Date().toISOString() };
      runMutation(
        () => api.updateStory(next),
        `Story “${input.name}” updated.`,
        (updated) => {
          if (updated !== undefined) upsertStory(updated);
        },
      );
    },
    [runMutation],
  );

  const requestDeleteStory = useCallback(
    (story: Story) => {
      const linked = tasks.filter((task) => task.storyId === story.id).length;
      setConfirmState({
        title: "Delete story",
        message:
          linked > 0
            ? `Delete “${story.name}”? Its ${linked} linked ${
                linked === 1 ? "task will" : "tasks will"
              } remain, no longer grouped under a story.`
            : `Delete “${story.name}”? This action cannot be undone.`,
        confirmLabel: "Delete story",
        onConfirm: () => {
          runMutation(
            () => api.deleteStory(story.id),
            `Story “${story.name}” deleted.`,
            () => removeStory(story.id),
          );
          setConfirmState(null);
        },
      });
    },
    [tasks, runMutation],
  );

  const handleCreateTeam = useCallback(
    (input: TeamInput) => {
      const now = new Date().toISOString();
      const team: Team = {
        id: createEntityId("team"),
        ...input,
        createdAt: now,
        updatedAt: now,
      };
      runMutation(
        () => api.createTeam(team),
        `Team “${input.name}” created.`,
        (created) => {
          if (created !== undefined) upsertTeam(created);
        },
      );
    },
    [runMutation],
  );

  const handleEditTeam = useCallback(
    (team: Team, input: TeamInput) => {
      const next = { ...team, ...input, updatedAt: new Date().toISOString() };
      runMutation(
        () => api.updateTeam(next),
        `Team “${input.name}” updated.`,
        (updated) => {
          if (updated !== undefined) upsertTeam(updated);
        },
      );
    },
    [runMutation],
  );

  const requestDeleteTeam = useCallback(
    (team: Team) => {
      // Wire v1.4 / flagged interpretation #2: deleting a team CASCADES its
      // memberships - the members survive (they lose the team link). The
      // confirm dialog warns; nothing blocks (the old "move or delete its
      // N owners first" guard is gone).
      const affected = members.filter((member) => member.teamIds.includes(team.id)).length;
      setConfirmState({
        title: "Delete team",
        message:
          affected > 0
            ? `Delete “${team.name}”? Its ${affected} ${affected === 1 ? "member" : "members"} will lose the team link (the members are NOT deleted). This action cannot be undone.`
            : `Delete “${team.name}”? This action cannot be undone.`,
        confirmLabel: "Delete team",
        onConfirm: () => {
          runMutation(
            () => api.deleteTeam(team.id),
            `Team “${team.name}” deleted.`,
            () => {
              removeTeam(team.id);
              // Strip the team link from the members' instant-apply state
              // (the server cascades the junction rows; the next full sync
              // confirms).
              for (const member of members) {
                if (member.teamIds.includes(team.id)) {
                  upsertMember({
                    ...member,
                    teamIds: member.teamIds.filter((id) => id !== team.id),
                  });
                }
              }
            },
          );
          setConfirmState(null);
        },
      });
    },
    [members, runMutation],
  );

  const handleCreateMember = useCallback(
    (input: MemberInput) => {
      const now = new Date().toISOString();
      const member: Member = {
        id: createEntityId("member"),
        ...input,
        // E39.7 §7: the form owns the role (default Developer). The account
        // link stays null - linking a Member to a login is an operator action
        // (accounts are created by the seed / an operator, never by the app).
        accountId: null,
        createdAt: now,
        updatedAt: now,
      };
      runMutation(
        () => api.createMember(member),
        `Member “${input.name}” added.`,
        (created) => {
          if (created !== undefined) upsertMember(created);
        },
      );
    },
    [runMutation],
  );

  const handleEditMember = useCallback(
    (member: Member, input: MemberInput) => {
      // Two ordered calls (the createTaskWithSubTasks pattern): the member
      // row first, then - ONLY when the role actually changed - the dedicated
      // role endpoint. Routing the role through PATCH /members/{id}/role (and
      // never through the member PATCH, which writes the column directly)
      // keeps the server's two refusals in force: your own role (flagged #9)
      // and demoting the Member who holds the workspace assignee (flagged #8,
      // whose 403 string renders verbatim as the error notice).
      const next = { ...member, ...input, updatedAt: new Date().toISOString() };
      const roleChanged = input.role !== member.role;
      runMutation(
        async () => {
          const updated = await api.updateMember(next);
          if (roleChanged) await api.updateMemberRole(member.id, input.role);
          return updated;
        },
        `Member “${input.name}” updated.`,
        (updated) => {
          if (updated !== undefined) upsertMember(updated);
        },
      );
    },
    [runMutation],
  );

  /**
   * The People row's role menu (§7): "Make Manager" / "Make Developer". The
   * server refuses a self-change (flagged #9) and a demotion of the workspace
   * assignee (flagged #8) - both answers are the server's own strings and
   * surface verbatim as the error notice.
   */
  const changeMemberRole = useCallback(
    (member: Member, role: MemberRole) => {
      if (member.role === role) return;
      runMutation(
        () => api.updateMemberRole(member.id, role),
        `“${member.name}” is now ${role === "manager" ? "a Manager" : "a Developer"}.`,
        (updated) => {
          if (updated !== undefined) upsertMember(updated);
        },
      );
    },
    [runMutation],
  );

  /**
   * The workspace-assignee control (§8): PATCH /workspaces/{id}/assignee.
   * Manager-only, and the target must be a manager-role Member of the active
   * workspace - the server's refusals (including "Reassign the workspace
   * assignee first.") render verbatim.
   */
  const setWorkspaceAssignee = useCallback(
    (assigneeMemberId: string | null) => {
      const workspaceId = getWorkspaceSnapshot().id;
      runMutation(
        () => api.updateWorkspaceAssignee(workspaceId, assigneeMemberId),
        null,
        (updated) => {
          if (updated !== undefined) upsertWorkspace(updated);
        },
      );
    },
    [runMutation],
  );

  const requestDeleteMember = useCallback(
    (member: Member) => {
      const assigned = tasks.filter((task) => task.assigneeId === member.id).length;
      if (assigned > 0) {
        setNotice({
          message: `Cannot delete “${member.name}” — reassign the ${assigned} ${
            assigned === 1 ? "task" : "tasks"
          } assigned to them first.`,
          variant: "error",
        });
        return;
      }
      setConfirmState({
        title: "Delete member",
        message: `Delete “${member.name}”? This action cannot be undone.`,
        confirmLabel: "Delete member",
        onConfirm: () => {
          runMutation(
            () => api.deleteMember(member.id),
            `Member “${member.name}” removed.`,
            () => removeMember(member.id),
          );
          setConfirmState(null);
        },
      });
    },
    [tasks, runMutation],
  );

  const dismissNotice = useCallback(() => setNotice(null), []);
  const closeConfirm = useCallback(() => setConfirmState(null), []);

  // Labels (E12.2): create-on-the-fly. The picker passes the name and a
  // deterministic palette color; on success we re-apply the snapshot and
  // return the new id so the caller can assign it in the same gesture.
  const [creatingLabel, setCreatingLabel] = useState(false);
  const createLabel = useCallback(
    async (name: string, color: string): Promise<string | null> => {
      const trimmed = name.trim();
      if (trimmed === "" || creatingLabel) return null;
      setCreatingLabel(true);
      try {
        const label = await api.createLabel({
          id: createEntityId("label"),
          name: trimmed,
          color,
        });
        upsertLabel(label); // E21.1: paint the new chip in this round trip
        await refresh();
        setNotice({ message: `Label “${trimmed}” created.`, variant: "success" });
        return label.id;
      } catch (error) {
        setNotice({
          message: error instanceof ApiError ? error.message : "Could not create the label.",
          variant: "error",
        });
        return null;
      } finally {
        setCreatingLabel(false);
      }
    },
    [creatingLabel, refresh],
  );

  /** Deleting a label cascades the task links (the tasks keep existing). */
  const deleteLabel = useCallback(
    (label: Label) => {
      runMutation(
        () => api.deleteLabel(label.id),
        `Label “${label.name}” deleted — linked tasks unlinked.`,
        () => removeLabelCascade(label.id),
      );
    },
    [runMutation],
  );

  // Discussion (wire v1.1): comments are client-supplied full documents (the
  // task-create pattern); the service validates references and owns the
  // task_commented activity event. Reactions are service-stamped - the client
  // only toggles, and the snapshot answers whether it created or removed one.

  const createComment = useCallback(
    (taskId: string, body: string, authorId: string | null) => {
      const trimmed = body.trim();
      if (trimmed.length === 0 || trimmed.length > 2000) return;
      const now = new Date().toISOString();
      const comment: TaskComment = {
        id: createEntityId("comment"),
        taskId,
        authorId,
        body: trimmed,
        createdAt: now,
        updatedAt: now,
      };
      runMutation(
        () => api.createComment(comment),
        null,
        (created) => {
          if (created !== undefined) upsertComment(created);
        },
      );
    },
    [runMutation],
  );

  /** Deleting a comment cascades its reactions (service-owned). */
  const deleteComment = useCallback(
    (commentId: string) => {
      runMutation(() => api.deleteComment(commentId), null, () => removeCommentCascade(commentId));
    },
    [runMutation],
  );

  /** Toggle the acting member's reaction: one exists for this (comment,
   *  owner, emoji) → remove it; otherwise ask the service to create it. */
  const toggleReaction = useCallback(
    (commentId: string, authorId: string, emoji: ReactionEmoji) => {
      const existing = getReactionsSnapshot().find(
        (reaction) =>
          reaction.commentId === commentId &&
          reaction.authorId === authorId &&
          reaction.emoji === emoji,
      );
      runMutation(
        () =>
          existing
            ? api.deleteReaction(commentId, existing.id)
            : api.toggleReaction(commentId, authorId, emoji),
        null,
        (result) => {
          if (existing) {
            removeReaction(existing.id);
          } else if (result !== undefined && result.created && result.reaction !== null) {
            upsertReaction(result.reaction);
          }
        },
      );
    },
    [runMutation],
  );

  return {
    notice,
    dismissNotice,
    confirmState,
    closeConfirm,
    applyStatus,
    updateTask,
    createLabel,
    deleteLabel,
    handleSaveTask,
    createSubTask,
    createTaskWithSubTasks,
    createComment,
    deleteComment,
    toggleReaction,
    requestDeleteTask,
    handleCreateProject,
    handleEditProject,
    requestDeleteProject,
    handleCreateStory,
    handleEditStory,
    requestDeleteStory,
    handleCreateTeam,
    handleEditTeam,
    requestDeleteTeam,
    handleCreateMember,
    handleEditMember,
    changeMemberRole,
    setWorkspaceAssignee,
    requestDeleteMember,
  };
}