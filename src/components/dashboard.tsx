"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  getActivitySnapshot,
  getAccountsSnapshot,
  getCommentsSnapshot,
  getLabelsSnapshot,
  getMembersSnapshot,
  getProjectsSnapshot,
  getReactionsSnapshot,
  getSelectedProjectSnapshot,
  getServerAccountsSnapshot,
  getServerActivitySnapshot,
  getServerCommentsSnapshot,
  getServerLabelsSnapshot,
  getServerMembersSnapshot,
  getServerProjectsSnapshot,
  getServerReactionsSnapshot,
  getServerSelectedProjectSnapshot,
  getServerStoriesSnapshot,
  getServerTasksSnapshot,
  getServerTeamsSnapshot,
  getServerConnectionSnapshot,
  getServerWorkspaceSnapshot,
  getConnectionSnapshot,
  getStoriesSnapshot,
  getTasksSnapshot,
  getTeamsSnapshot,
  getWorkspaceSnapshot,
  setSelectedProjectStore,
  subscribe,
} from "@/lib/store";
import {
  bootstrapAuth,
  getAuthSnapshot,
  getServerAuthSnapshot,
  myMemberId,
  role,
  signOut,
  subscribeAuth,
} from "@/lib/auth";
import { applyAuthScope } from "@/lib/auth-scope";
import { useScopedWorkspace } from "@/lib/use-scoped-workspace";
import { useCapabilities } from "@/lib/use-capabilities";
import { useTheme } from "@/lib/use-theme";
import { useWorkspaceMutations } from "@/lib/use-workspace-mutations";
import LoginView, { AuthBootScreen, NoWorkspaceAccessScreen } from "./login-view";
import type {
  Member,
  MemberInput,
  Project,
  ProjectInput,
  Story,
  StoryInput,
  Task,
  Team,
  TeamInput,
  View,
} from "@/lib/types";
import { BoardView } from "./board-view";
import { TimelineView } from "./timeline-view";
import { DependencyView } from "./dependency-view";
import { SearchView, type SearchTarget } from "./search-view";
import { DashboardView } from "./dashboard-view";
import { PeopleView } from "./people-view";
import { ProjectsView } from "./projects-view";
import { DesktopSidebar, MobileHeader } from "./sidebar";
import { StoriesView } from "./stories-view";
import { Topbar } from "./topbar";
import { OverlayLayer } from "./overlay-layer";
import {
  TaskDefinition,
  type TaskDefinitionPrefill,
  type TaskFormState,
} from "./task-definition";
import { TaskQuickCreate } from "./task-quick-create";
import { TasksView } from "./tasks-view";
import { type TaskPanelHandlers } from "./task-context-pane";
import {
  EntityDefinition,
  type Entity,
  type EntityInput,
  type EntityKind,
} from "./entity-definition";

// Keyboard view shortcuts: 1–8 (same order as the sidebar's views).
// E33.1: "graph" left the set - the throughput graph now lives inside the
// Dashboard (see dashboard-graph.tsx), so the shortcuts renumber.
const VIEW_SHORTCUT_ORDER: View[] = [
  "dashboard", "tasks", "projects", "stories",
  "kanban", "people", "timeline", "dependencies",
];

/** Static placeholder shown while the time-dependent overview streams in. */
function OverviewFallback() {
  return (
    <div className="space-y-6" aria-hidden="true">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="h-24 animate-pulse rounded-md border border-hairline bg-surface/40" />
        <div className="h-24 animate-pulse rounded-md border border-hairline bg-surface/40" />
        <div className="h-24 animate-pulse rounded-md border border-hairline bg-surface/40" />
        <div className="h-24 animate-pulse rounded-md border border-hairline bg-surface/40" />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="h-64 animate-pulse rounded-lg border border-hairline bg-surface/40" />
        <div className="h-64 animate-pulse rounded-lg border border-hairline bg-surface/40" />
      </div>
    </div>
  );
}

export default function Dashboard() {
  const tasks = useSyncExternalStore(subscribe, getTasksSnapshot, getServerTasksSnapshot);
  const service = useSyncExternalStore(
    subscribe,
    getConnectionSnapshot,
    getServerConnectionSnapshot,
  );
  // The auth gate (FRONTEND.md §1): the session is resolved once on mount, and
  // the workspace loads only when there IS one (use-workspace-mutations owns
  // that half). The server snapshot is `unknown`, so the first paint is the
  // skeleton on both sides - no hydration mismatch.
  const auth = useSyncExternalStore(subscribeAuth, getAuthSnapshot, getServerAuthSnapshot);
  useEffect(() => {
    void bootstrapAuth();
  }, []);
  // The signed-in identity: the sidebar footer chip (FRONTEND.md §4) and the
  // role the affordance matrix reads. `myMemberId` is the Developer's own-task
  // key (D3) - the same id the server compares against the stored assignee.
  const handleSignOut = useCallback(() => {
    void signOut();
  }, []);
  const userChip = auth.account
    ? { displayName: auth.account.displayName, role: role(auth) }
    : null;
  const currentMemberId = myMemberId(auth);
  // E39.7 §6: the shell's one role-aware decision. Every "open the task
  // definition page" entry point (the row hover action, the panel's ⋯ menu,
  // the right-click menu, the Dashboard's Up-next rows) funnels through
  // `openEditForm`, so guarding it here makes the definition page unreachable
  // for a task this session may not edit - the matrix row's "definition page
  // unreachable" clause - without touching any view's signature. The server
  // stays the enforcer; this only stops the UI from offering the door.
  const caps = useCapabilities();
  const activity = useSyncExternalStore(
    subscribe,
    getActivitySnapshot,
    getServerActivitySnapshot,
  );
  const projects = useSyncExternalStore(
    subscribe,
    getProjectsSnapshot,
    getServerProjectsSnapshot,
  );
  const teams = useSyncExternalStore(subscribe, getTeamsSnapshot, getServerTeamsSnapshot);
  const members = useSyncExternalStore(subscribe, getMembersSnapshot, getServerMembersSnapshot);
  const stories = useSyncExternalStore(
    subscribe,
    getStoriesSnapshot,
    getServerStoriesSnapshot,
  );
  const selectedProjectId = useSyncExternalStore(
    subscribe,
    getSelectedProjectSnapshot,
    getServerSelectedProjectSnapshot,
  );
  const labels = useSyncExternalStore(
    subscribe,
    getLabelsSnapshot,
    getServerLabelsSnapshot,
  );
  const comments = useSyncExternalStore(
    subscribe,
    getCommentsSnapshot,
    getServerCommentsSnapshot,
  );
  const commentReactions = useSyncExternalStore(
    subscribe,
    getReactionsSnapshot,
    getServerReactionsSnapshot,
  );
  // E39.7 §7/§8: the login accounts (the People directory's badges) and the
  // workspace root block (the assignee control). Both ride the store's existing
  // convergence path, so a change on another client lands here too.
  const accounts = useSyncExternalStore(
    subscribe,
    getAccountsSnapshot,
    getServerAccountsSnapshot,
  );
  const workspace = useSyncExternalStore(
    subscribe,
    getWorkspaceSnapshot,
    getServerWorkspaceSnapshot,
  );
  const [view, setView] = useState<View>("dashboard");
  // Search page (E9.3): the view it was opened from (Esc returns there) and
  // a one-shot click-through target the destination view seeds its open/
  // selected state from on mount.
  const [searchFrom, setSearchFrom] = useState<View>("dashboard");
  const [pendingNav, setPendingNav] = useState<
    | { kind: "task"; id: string }
    | { kind: "project"; id: string }
    | { kind: "story"; id: string }
    | { kind: "person"; id: string }
    | null
  >(null);
  // View-specific search (E9.1): owned by the shell, rendered in the topbar,
  // fed to the active view. Reset on navigation so a stale query never leaks
  // from one view into the next.
  const [viewSearch, setViewSearch] = useState("");
  // Task definition page (E11.3: edit-only). All "New task" entry points open
  // the quick-create modal instead (see quickCreate below).
  const [taskFormState, setTaskFormState] = useState<TaskFormState>({
    open: false,
    task: null,
    prefill: {},
  });
  // Quick-create modal (E11.3, modern "New issue" pattern): the compact
  // create surface opened by every New-task entry point, pre-filled with the
  // current context (project/member/story/status).
  const [quickCreate, setQuickCreate] = useState<{
    open: boolean;
    prefill: TaskDefinitionPrefill;
  }>({ open: false, prefill: {} });
  // Auto-save seam (E11.3): the definition page registers a commit function
  // here; left-nav clicks while the page is open commit valid pending edits.
  const taskAutoSaveRef = useRef<(() => void) | null>(null);
  // Entity definition page (E18.1): the shared create/edit landing page for
  // project/story/team/member, on the task-definition chrome. The shell owns
  // its open state; left-nav clicks auto-save valid pending edits through
  // the same seam pattern as the task page.
  const [entityFormState, setEntityFormState] = useState<{
    open: boolean;
    kind: EntityKind;
    entity: Entity | null;
  }>({ open: false, kind: "project", entity: null });
  const entityAutoSaveRef = useRef<(() => void) | null>(null);

  const { theme, cycleTheme } = useTheme();

  const openQuickCreate = useCallback(
    (prefill: TaskDefinitionPrefill = {}) => setQuickCreate({ open: true, prefill }),
    [],
  );

  const openEditForm = useCallback(
    (task: Task) => {
      if (!caps.editTask(task)) return;
      setTaskFormState({ open: true, task, prefill: {} });
    },
    [caps],
  );
  const closeTaskForm = useCallback(
    () => setTaskFormState({ open: false, task: null, prefill: {} }),
    [],
  );
  const closeQuickCreate = useCallback(
    () => setQuickCreate({ open: false, prefill: {} }),
    [],
  );
  // The save path closes whichever task surface triggered it.
  const closeTaskSurface = useCallback(() => {
    setTaskFormState({ open: false, task: null, prefill: {} });
    setQuickCreate({ open: false, prefill: {} });
  }, []);
  // Leaving through the left nav while the edit page is open: commit any
  // valid pending edits (auto-save), then close the page unconditionally so
  // navigation is always allowed (user feedback 2026-11-26).
  const exitTaskFormWithAutoSave = useCallback(() => {
    taskAutoSaveRef.current?.();
    setTaskFormState({ open: false, task: null, prefill: {} });
  }, []);
  // E23.2: Blocks row click on the edit page - the page auto-saved dirty
  // valid edits (and refused dirty invalid) before calling this, so just
  // swap the open task; the page remounts on the key change.
  const editTaskFromPage = useCallback(
    (target: Task) => setTaskFormState({ open: true, task: target, prefill: {} }),
    [],
  );
  const openEntityForm = useCallback(
    (kind: EntityKind, entity: Entity | null) =>
      setEntityFormState({ open: true, kind, entity }),
    [],
  );
  const closeEntityForm = useCallback(
    () => setEntityFormState({ open: false, kind: "project", entity: null }),
    [],
  );
  // Leaving through the left nav while an entity page is open: commit valid
  // pending edits (auto-save), then close the page unconditionally.
  const exitEntityFormWithAutoSave = useCallback(() => {
    entityAutoSaveRef.current?.();
    setEntityFormState({ open: false, kind: "project", entity: null });
  }, []);
  const navigate = useCallback(
    (next: View) => {
      if (taskFormState.open) exitTaskFormWithAutoSave();
      if (entityFormState.open) exitEntityFormWithAutoSave();
      setView(next);
      setViewSearch("");
      // A plain navigation never carries a click-through target.
      setPendingNav(null);
    },
    [taskFormState.open, exitTaskFormWithAutoSave, entityFormState.open, exitEntityFormWithAutoSave],
  );

  // Search page entry (E9.3): sidebar "Search or jump to", ⌘K, and the
  // mobile header all open the dedicated results view.
  const openSearch = useCallback(() => {
    if (taskFormState.open) exitTaskFormWithAutoSave();
    if (entityFormState.open) exitEntityFormWithAutoSave();
    setSearchFrom(view === "search" ? searchFrom : view);
    setViewSearch("");
    setPendingNav(null);
    setView("search");
  }, [view, searchFrom, taskFormState.open, exitTaskFormWithAutoSave, entityFormState.open, exitEntityFormWithAutoSave]);

  const handleSelectProject = useCallback(
    (id: string) => setSelectedProjectStore(id),
    [],
  );

  // Search page (E9.3): opened from the sidebar "Search or jump to" action,
  // ⌘K, and the mobile header. Replaces the old focus-the-view-input
  // behavior - the per-view inputs are the in-view search, the page is the
  // global search.
  const handleSearch = openSearch;

  // One mutation path for every surface (rows, panel, board, palette):
  // each handler runs the matching REST call and re-applies the server's
  // workspace snapshot, so the client can never drift from the service.
  const mutations = useWorkspaceMutations({
    tasks,
    members,
    selectedProjectId,
    editingTask: taskFormState.task,
    onTaskFormSaved: closeTaskSurface,
  });
  const {
    activeProject,
    scopedTasks,
    scopedActivity,
    scopedStories,
    scopedStoryTaskCounts,
    memberTaskCounts,
  } = useScopedWorkspace({ tasks, projects, stories, activity, selectedProjectId });

  // The Dashboard is the ONE role-scoped surface (FRONTEND.md §10): a
  // Developer's cards are computed over their own work. Every other view shows
  // the whole workspace to both roles (the story: "in other views, they can
  // view all tasks/projects/views/people"). `applyAuthScope` returns the
  // inputs unchanged - referentially - for a Manager, so the Manager's
  // Dashboard is byte-identical to today's and the scoped branch below is
  // only ever reached by a Developer.
  const dash = useMemo(
    () =>
      applyAuthScope({
        role: role(auth),
        myMemberId: currentMemberId,
        tasks,
        projects,
        stories,
        activity,
      }),
    [auth, currentMemberId, tasks, projects, stories, activity],
  );
  // The member scope intersected with the selected project: the project
  // scoping `useScopedWorkspace` already did, recomputed over the member's
  // world (E6.2's entityId rule - their tasks, their projects, the stories
  // their tasks reference).
  const dashTasks = useMemo(
    () =>
      selectedProjectId === "all"
        ? dash.tasks
        : dash.tasks.filter((task) => task.projectId === selectedProjectId),
    [dash, selectedProjectId],
  );
  const dashActivity = useMemo(() => {
    if (selectedProjectId === "all") return dash.activity;
    const related = new Set<string>([selectedProjectId]);
    const storyIds = new Set<string>();
    for (const task of dashTasks) {
      related.add(task.id);
      if (task.storyId !== null) storyIds.add(task.storyId);
    }
    for (const story of stories) {
      if (storyIds.has(story.id)) related.add(story.id);
    }
    return dash.activity.filter(
      (event) => event.entityId !== null && related.has(event.entityId),
    );
  }, [dash, dashTasks, stories, selectedProjectId]);

  // E27.3: the shared task-pane handlers for the entity views (Projects /
  // Stories, and People in E27.4) - the same mutation paths the Tasks
  // workbench uses, passed down as one object.
  const entityPanelHandlers = useMemo<TaskPanelHandlers>(
    () => ({
      onEdit: openEditForm,
      onDelete: (task) => mutations.requestDeleteTask(task),
      onTaskLabelChange: (taskId, labelIds) => mutations.updateTask(taskId, { labelIds }),
      onCreateLabel: (name, color) => mutations.createLabel(name, color),
      onDeleteLabel: (label) => mutations.deleteLabel(label),
      onPostComment: (taskId, body, authorId) => mutations.createComment(taskId, body, authorId),
      onToggleReaction: (commentId, authorId, emoji) =>
        mutations.toggleReaction(commentId, authorId, emoji),
      onDeleteComment: (commentId) => mutations.deleteComment(commentId),
    }),
    [mutations, openEditForm],
  );

  // Search click-through (E9.3): set the one-shot target, then navigate.
  // A task (or a story whose tasks are all out of scope) in another project
  // unpins the project context so the destination view actually shows it.
  const openSearchResult = useCallback(
    (target: SearchTarget) => {
      if (target.kind === "task") {
        const task = tasks.find((t) => t.id === target.id);
        if (!task) return;
        if (selectedProjectId !== "all" && task.projectId !== selectedProjectId) {
          setSelectedProjectStore("all");
        }
      }
      if (target.kind === "story") {
        const story = stories.find((s) => s.id === target.id);
        if (!story) return;
        const inScope = scopedTasks.some((t) => t.storyId === story.id);
        if (selectedProjectId !== "all" && !inScope) {
          setSelectedProjectStore("all");
        }
      }
      const viewByKind: Record<SearchTarget["kind"], View> = {
        task: "tasks",
        project: "projects",
        story: "stories",
        person: "people",
      };
      setPendingNav({ kind: target.kind, id: target.id });
      setViewSearch("");
      setView(viewByKind[target.kind]);
    },
    [tasks, stories, scopedTasks, selectedProjectId],
  );

  // Keyboard shortcuts: ⌘K opens the search page (from anywhere, even while
  // typing); Esc returns from it; "n" opens the task form; 1–8 switch views.
  // Ignored while typing in a field or while a dialog is open.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && (event.key === "k" || event.key === "K")) {
        if (
          taskFormState.open || entityFormState.open || quickCreate.open || mutations.confirmState !== null
        ) return;
        event.preventDefault();
        openSearch();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (view === "search" && event.key === "Escape" && taskFormState.open === false && entityFormState.open === false) {
        setView(searchFrom);
        return;
      }
      if (
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (taskFormState.open || entityFormState.open || quickCreate.open || mutations.confirmState !== null) return;
      if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        openQuickCreate();
      } else if (/^[1-9]$/.test(event.key)) {
        const next = VIEW_SHORTCUT_ORDER[Number(event.key) - 1];
        if (next !== undefined) setView(next);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [taskFormState.open, entityFormState.open, quickCreate.open, mutations.confirmState, openQuickCreate, openSearch, view, searchFrom]);

  // Discussion (E15.2): the definition page is edit-only, so the task being
  // edited always exists - slice its comments/reactions for the page.
  const definitionTaskId =
    taskFormState.open && taskFormState.task ? taskFormState.task.id : null;
  const definitionComments = useMemo(
    () => (definitionTaskId ? comments.filter((c) => c.taskId === definitionTaskId) : []),
    [comments, definitionTaskId],
  );
  const definitionReactions = useMemo(() => {
    const ids = new Set(definitionComments.map((c) => c.id));
    return commentReactions.filter((r) => ids.has(r.commentId));
  }, [definitionComments, commentReactions]);

  // Entity page save (E18.1): dispatch to the matching mutation by kind,
  // then close the page. The mutation path re-applies the server snapshot,
  // so every surface converges on the service's state.
  function saveEntityForm(input: EntityInput) {
    const { kind, entity } = entityFormState;
    if (kind === "project") {
      if (entity) mutations.handleEditProject(entity as Project, input as ProjectInput);
      else mutations.handleCreateProject(input as ProjectInput);
    } else if (kind === "story") {
      if (entity) mutations.handleEditStory(entity as Story, input as StoryInput);
      else mutations.handleCreateStory(input as StoryInput);
    } else if (kind === "team") {
      if (entity) mutations.handleEditTeam(entity as Team, input as TeamInput);
      else mutations.handleCreateTeam(input as TeamInput);
    } else {
      if (entity) mutations.handleEditMember(entity as Member, input as MemberInput);
      else mutations.handleCreateMember(input as MemberInput);
    }
    closeEntityForm();
  }

  // Entity page delete: close the page, then open the existing confirm
  // dialog (RESTRICT guards and linked-entity messaging live in the
  // mutation handlers, unchanged).
  function requestDeleteEntity() {
    const { kind, entity } = entityFormState;
    if (!entity) return;
    if (kind === "project") mutations.requestDeleteProject(entity as Project);
    else if (kind === "story") mutations.requestDeleteStory(entity as Story);
    else if (kind === "team") mutations.requestDeleteTeam(entity as Team);
    else mutations.requestDeleteMember(entity as Member);
    closeEntityForm();
  }

  // The gate (FRONTEND.md §1): the auth surfaces REPLACE the shell - an
  // anonymous user never sees the sidebar, the topbar, or a false-zero
  // workspace. Every hook above has run unconditionally, so these early
  // returns cannot break the hook order.
  if (auth.status === "unknown") return <AuthBootScreen notice={auth.notice} />;
  if (auth.status === "anon") return <LoginView serverNotice={auth.notice} />;
  if (auth.memberships.length === 0) {
    // Authenticated with no Member row: the server answers 403
    // `no_workspace_membership` on every data route, so the UI says so rather
    // than rendering an empty workspace (DESIGN.md §7, flagged #6).
    return <NoWorkspaceAccessScreen onSignOut={() => void signOut()} />;
  }

  return (
    <div className="min-h-dvh bg-bg text-tx1">
      <div className="mx-auto flex min-h-dvh w-full max-w-[1440px]">
        {/* The sidebar is on every view: Kanban is shelled (D-E9) and main's
            width cap is lifted below so the four columns get the full main
            width. The board's back button returns to the dashboard. */}
        <DesktopSidebar
          view={view}
          onNavigate={navigate}
          projects={projects}
          tasks={tasks}
          selectedProjectId={selectedProjectId}
          onSelectProject={handleSelectProject}
          theme={theme}
          onCycleTheme={cycleTheme}
          service={service}
          onNewTask={() => openQuickCreate(activeProject ? { projectId: activeProject.id } : {})}
          onSearch={handleSearch}
          user={userChip}
          onSignOut={handleSignOut}
        />
        {/*
          The Tasks workbench (direction B) locks to the viewport at lg+: the
          list column and the context panel each scroll independently, so the
          panel never scrolls with the page. The Kanban board, Timeline, and
          Dependencies join the viewport lock (E30.2–E30.4) so their shared
          PlanningFrame (E30.1) resolves to a determinate height. Other views
          keep the normal document flow.
        */}
        <div
          className={`flex min-w-0 flex-1 flex-col ${
            view === "tasks" ||
            view === "search" ||
            view === "projects" ||
            view === "stories" ||
            view === "people" ||
            view === "kanban" ||
            view === "timeline" ||
            view === "dependencies"
              ? "lg:h-dvh lg:overflow-hidden"
              : ""
          }`}
        >
          {/* While any definition page is open the topmost bar(s) are
              hidden: the page's own header (back / title / cancel /
              create) is the only top bar, so two bars never stack (user
              feedback 2026-11-26). */}
          {!taskFormState.open && !entityFormState.open ? (
            <>
              <MobileHeader
                view={view}
                onNavigate={navigate}
                projects={projects}
                tasks={tasks}
                selectedProjectId={selectedProjectId}
                onSelectProject={handleSelectProject}
                theme={theme}
                onCycleTheme={cycleTheme}
                service={service}
                onNewTask={() => openQuickCreate(activeProject ? { projectId: activeProject.id } : {})}
                onSearch={handleSearch}
                user={userChip}
                onSignOut={handleSignOut}
              />
              <Topbar
                view={view}
                search={viewSearch}
                onSearchChange={setViewSearch}
                onNewTask={() => openQuickCreate(activeProject ? { projectId: activeProject.id } : {})}
              />
            </>
          ) : null}
          <main
            className={
              // E25: the four list workbenches (Tasks, Projects, Stories,
              // People) share the padding-free main frame; rows own their
              // own left padding (the rows start flush, like the Tasks view).
              view === "tasks" ||
              view === "projects" ||
              view === "stories" ||
              view === "people" ||
              view === "dashboard"
                // E30.5: the dashboard main frame is left-flush like the list
                // workbenches - no horizontal padding and no max-w cap (the
                // view root owns its vertical spacing).
                ? "relative mx-auto w-full flex-1 min-h-0"
                : view === "kanban" ||
                  view === "timeline" ||
                  view === "dependencies"
                  // E30.2–E30.5: the Planning views sit in the shared
                  // PlanningFrame (E30.1) - a flex column that fills main's
                  // padded region, so the frame (and the outer container it
                  // owns) gets a determinate height.
                  ? "relative mx-auto flex w-full flex-1 min-h-0 flex-col max-w-none p-4 sm:p-6 lg:p-8"
                  : view === "search"
                    ? "relative mx-auto w-full flex-1 min-h-0 px-4 py-4 sm:px-6"
                    : "relative mx-auto w-full flex-1 min-h-0"
            }
          >
            {view === "dashboard" ? (
              <Suspense fallback={<OverviewFallback />}>
                {/* Until the workspace is ready the store may be empty (the
                    first load) or stale (an error state); render the skeleton
                    - never a false "0" dashboard - for BOTH the connecting and
                    the error status, so the view never shows invented data
                    (E38.1). The error toast comes from the overlay layer. */}
                {service.status === "ready" ? (
                  <DashboardView
                    tasks={dash.scoped ? dashTasks : scopedTasks}
                    projects={
                      activeProject
                        ? [activeProject]
                        : dash.scoped
                          ? dash.projects
                          : projects
                    }
                    allProjects={dash.scoped ? dash.projects : projects}
                    members={members}
                    activity={dash.scoped ? dashActivity : scopedActivity}
                    onOpenBoard={() => setView("kanban")}
                    onOpenTask={openEditForm}
                    onNewTask={() =>
                      openQuickCreate(activeProject ? { projectId: activeProject.id } : {})
                    }
                  />
                ) : (
                  <OverviewFallback />
                )}
              </Suspense>
            ) : view === "tasks" ? (
              <TasksView
                tasks={scopedTasks}
                projects={projects}
                stories={stories}
                members={members}
                activities={scopedActivity}
                pinnedProjectId={activeProject ? activeProject.id : null}
                search={viewSearch}
                onSearchChange={setViewSearch}
                initialSelectedTaskId={
                  pendingNav?.kind === "task" ? pendingNav.id : undefined
                }
                onNewTask={() =>
                  openQuickCreate(activeProject ? { projectId: activeProject.id } : {})
                }
                onOpenBoard={() => setView("kanban")}
                onEdit={openEditForm}
                onDelete={mutations.requestDeleteTask}
                onStatusChange={(task, status) => mutations.applyStatus(task.id, status)}
                onPriorityChange={(task, priority) => mutations.updateTask(task.id, { priority })}
                labels={labels}
                onTaskLabelChange={(taskId, labelIds) =>
                  mutations.updateTask(taskId, { labelIds })
                }
                onCreateLabel={mutations.createLabel}
                onDeleteLabel={mutations.deleteLabel}
                comments={comments}
                reactions={commentReactions}
                onPostComment={mutations.createComment}
                onToggleReaction={mutations.toggleReaction}
                onDeleteComment={mutations.deleteComment}
              />
            ) : view === "projects" ? (
              <ProjectsView
                projects={projects}
                tasks={tasks}
                members={members}
                stories={stories}
                labels={labels}
                activities={scopedActivity}
                comments={comments}
                reactions={commentReactions}
                panelHandlers={entityPanelHandlers}
                search={viewSearch}
                initialSelectedProjectId={
                  pendingNav?.kind === "project" ? pendingNav.id : undefined
                }
                onOpenProjectEditor={(project) => openEntityForm("project", project)}
                onDeleteProject={mutations.requestDeleteProject}
                onNewTaskForProject={(projectId) => openQuickCreate({ projectId })}
              />
            ) : view === "stories" ? (
              <StoriesView
                stories={scopedStories}
                projects={projects}
                taskCounts={scopedStoryTaskCounts}
                tasks={scopedTasks}
                members={members}
                labels={labels}
                activities={scopedActivity}
                comments={comments}
                reactions={commentReactions}
                panelHandlers={entityPanelHandlers}
                search={viewSearch}
                initialSelectedStoryId={
                  pendingNav?.kind === "story" ? pendingNav.id : undefined
                }
                onOpenStoryEditor={(story) => openEntityForm("story", story)}
                onDeleteStory={mutations.requestDeleteStory}
                onNewTaskForStory={(storyId) =>
                  openQuickCreate(
                    activeProject ? { storyId, projectId: activeProject.id } : { storyId },
                  )
                }
              />
            ) : view === "people" ? (
              <PeopleView
                teams={teams}
                members={members}
                accounts={accounts}
                workspace={workspace}
                taskCounts={memberTaskCounts}
                tasks={tasks}
                projects={projects}
                stories={stories}
                labels={labels}
                activities={scopedActivity}
                comments={comments}
                reactions={commentReactions}
                panelHandlers={entityPanelHandlers}
                search={viewSearch}
                initialSelectedMemberId={
                  pendingNav?.kind === "person" ? pendingNav.id : undefined
                }
                onOpenTeamEditor={(team) => openEntityForm("team", team)}
                onDeleteTeam={mutations.requestDeleteTeam}
                onOpenMemberEditor={(member) => openEntityForm("member", member)}
                onDeleteMember={mutations.requestDeleteMember}
                onChangeRole={mutations.changeMemberRole}
                onSetWorkspaceAssignee={mutations.setWorkspaceAssignee}
                onNewTaskForMember={(assigneeId) => openQuickCreate({ assigneeId })}
              />
            ) : view === "timeline" ? (
              <TimelineView
                tasks={scopedTasks}
                allTasks={tasks}
                members={members}
                stories={stories}
                search={viewSearch}
                projects={projects}
                activities={scopedActivity}
                labels={labels}
                comments={comments}
                reactions={commentReactions}
                panelHandlers={entityPanelHandlers}
              />
            ) : view === "dependencies" ? (
              <DependencyView
                tasks={scopedTasks}
                allTasks={tasks}
                members={members}
                search={viewSearch}
                projects={projects}
                stories={stories}
                activities={scopedActivity}
                labels={labels}
                comments={comments}
                reactions={commentReactions}
                panelHandlers={entityPanelHandlers}
              />
            ) : view === "search" ? (
              <SearchView
                tasks={tasks}
                projects={projects}
                stories={stories}
                members={members}
                teams={teams}
                onNavigate={openSearchResult}
              />
            ) : (
              <BoardView
                tasks={scopedTasks}
                members={members}
                search={viewSearch}
                onMoveTask={mutations.applyStatus}
                onNewTask={(status) =>
                  openQuickCreate({
                    status,
                    ...(activeProject ? { projectId: activeProject.id } : {}),
                  })
                }
                projects={projects}
                stories={stories}
                activities={scopedActivity}
                labels={labels}
                comments={comments}
                reactions={commentReactions}
                panelHandlers={entityPanelHandlers}
              />
            )}
            {/* Task definition page (E11.1 follow-up, E11.3 edit-only): rendered
                inside the shell - the sidebar and topbar stay visible and the
                page spans the main content region (the view stays mounted
                underneath, so its filters/selection survive a round trip).
                Left-nav clicks auto-save valid pending edits via the
                autoSaveRef seam before closing and navigating. */}
            {taskFormState.open && taskFormState.task ? (
              <TaskDefinition
                key={taskFormState.task.id}
                task={taskFormState.task}
                projects={projects}
                members={members}
                stories={stories}
                tasks={tasks}
                labels={labels}
                onCreateLabel={mutations.createLabel}
                onDeleteLabel={mutations.deleteLabel}
                comments={definitionComments}
                reactions={definitionReactions}
                onPostComment={mutations.createComment}
                onToggleReaction={mutations.toggleReaction}
                onDeleteComment={mutations.deleteComment}
                onAddSubTask={mutations.createSubTask}
                autoSaveRef={taskAutoSaveRef}
                onEditTask={editTaskFromPage}
                onClose={closeTaskForm}
                onSave={mutations.handleSaveTask}
              />
            ) : null}
            {/* Entity definition page (E18.1): the shared create/edit
                landing page for project/story/team/member, on the
                task-definition chrome. Left-nav clicks auto-save valid
                pending edits through the same seam as the task page;
                delete goes through the shared confirm dialog. */}
            {entityFormState.open ? (
              <EntityDefinition
                key={entityFormState.entity?.id ?? `new-${entityFormState.kind}`}
                kind={entityFormState.kind}
                entity={entityFormState.entity}
                teams={teams}
                members={members}
                tasks={tasks}
                autoSaveRef={entityAutoSaveRef}
                onClose={closeEntityForm}
                onDelete={requestDeleteEntity}
                onSave={saveEntityForm}
              />
            ) : null}
          </main>
        </div>
      </div>

      <OverlayLayer service={service} mutations={mutations} />

      {/* Quick-create task modal (E11.3): every New-task entry point opens
          this compact surface; the definition page is edit-only. Rendered
          after the overlay layer so it sits above the app and its notices
          stay reachable. */}
      {quickCreate.open ? (
        <TaskQuickCreate
          prefill={quickCreate.prefill}
          projects={projects}
          members={members}
          stories={stories}
          labels={labels}
          onCreateLabel={mutations.createLabel}
          onDeleteLabel={mutations.deleteLabel}
          tasks={tasks}
          onClose={closeQuickCreate}
          onSave={mutations.createTaskWithSubTasks}
        />
      ) : null}
    </div>
  );
}
