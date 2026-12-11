"use client";

import { useId, useState, type ComponentType, type ReactNode } from "react";
import { selectClass } from "@/lib/styles";
import type { ConnectionState } from "@/lib/store";
import type { MemberRole, Project, Task, View } from "@/lib/types";
import { RoleBadge } from "./badge";
import {
  ChevronDownIcon,
  DependenciesIcon,
  FolderIcon,
  GanttIcon,
  KanbanIcon,
  LayoutDashboardIcon,
  ListTodoIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  SearchIcon,
  SunIcon,
  TargetIcon,
  TeamIcon,
  TimelineIcon,
  type IconProps,
} from "./icons";

interface NavItem {
  id: View;
  label: string;
  Icon: ComponentType<IconProps>;
}

const NAV_ITEMS: NavItem[] = [
  { id: "dashboard", label: "Dashboard", Icon: LayoutDashboardIcon },
  { id: "tasks", label: "Tasks", Icon: ListTodoIcon },
  { id: "projects", label: "Projects", Icon: FolderIcon },
  { id: "stories", label: "Stories", Icon: TargetIcon },
  { id: "people", label: "People", Icon: TeamIcon },
];

/**
 * The Planning group: board + timeline + dependencies (D-E9). Kanban moved
 * here. E33.1: the Graph view left the group - the throughput graph is now
 * embedded in the Dashboard (between the two card rows).
 */
const PLANNING_ITEMS: NavItem[] = [
  { id: "kanban", label: "Kanban", Icon: KanbanIcon },
  { id: "timeline", label: "Timeline", Icon: TimelineIcon },
  { id: "dependencies", label: "Dependencies", Icon: DependenciesIcon },
];

const PLANNING_VIEWS: View[] = ["kanban", "timeline", "dependencies"];

interface SidebarProps {
  view: View;
  onNavigate: (view: View) => void;
  projects: Project[];
  tasks: Task[];
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  theme: "dark" | "light" | "system";
  onCycleTheme: () => void;
  service: ConnectionState;
  onNewTask: () => void;
  onSearch: () => void;
  /** The signed-in user for the footer chip (E39.7; FRONTEND.md §4): display
   *  name + the per-workspace role. Null renders nothing (the shell never
   *  reaches the sidebar anonymous - the auth gate replaces it). */
  user: { displayName: string; role: MemberRole | null } | null;
  onSignOut: () => void;
}

/** The role badge lives in badge.tsx (E39.7): the sidebar chip and the People
 *  directory share one recipe, so "how a role looks" has a single source. */

/** The signed-in user, above the service dot: name, role badge, sign out. */
function UserChip({ user, onSignOut }: Pick<SidebarProps, "user" | "onSignOut">) {
  if (user === null) return null;
  return (
    <div className="flex items-center gap-1.5 px-2 py-0.5">
      <span
        className="min-w-0 flex-1 truncate text-[11px] font-medium text-tx1"
        title={user.displayName}
      >
        {user.displayName}
      </span>
      {user.role !== null && <RoleBadge role={user.role} />}
      <button
        type="button"
        onClick={onSignOut}
        title="Sign out"
        aria-label="Sign out"
        className="shrink-0 rounded px-1 py-0.5 text-[10px] text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        Sign out
      </button>
    </div>
  );
}

/** Cycles the color theme; the icon reflects the current choice. The button's
 *  visible text ("Theme: System|Dark|Light") is a pinned e2e contract. */
function ThemeToggle({ theme, onCycleTheme }: Pick<SidebarProps, "theme" | "onCycleTheme">) {
  const Icon = theme === "dark" ? MoonIcon : theme === "light" ? SunIcon : MonitorIcon;
  const label = theme === "dark" ? "Dark" : theme === "light" ? "Light" : "System";
  return (
    <button
      type="button"
      onClick={onCycleTheme}
      title={`Theme: ${label}. Click to change.`}
      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[11px] font-medium text-tx2 transition-colors duration-150 hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <Icon className="h-3.5 w-3.5 shrink-0" />
      Theme: {label}
    </button>
  );
}

/** Small quiet 24px icon action for the workspace header. */
function HeaderAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-tx2 transition-colors duration-150 hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {children}
    </button>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return <p className="px-3 pb-1 font-mono text-[10px] font-medium uppercase tracking-[0.075em] text-tx4">{children}</p>;
}

function CountTag({ count }: { count: number }) {
  return <span className="ml-auto font-mono text-[10px] tabular-nums text-tx4">{count}</span>;
}

/**
 * Workspace header (E34): the 80px BeanBoss mark (the logo image carries the
 * wordmark) with the search quick action beside it, and the full-width
 * brand-gradient "New task" button below (mockup .btn-new).
 */
function WorkspaceHeader({ onNewTask, onSearch }: Pick<SidebarProps, "onNewTask" | "onSearch">) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-start gap-3">
        <img
          src="/beanboss-mark.png"
          alt=""
          aria-hidden="true"
          className="h-20 w-20 shrink-0 rounded-2xl"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-1">
          <div className="flex shrink-0 items-center gap-1">
            <HeaderAction label="Search or jump to" onClick={onSearch}>
              <SearchIcon className="h-3.5 w-3.5" />
            </HeaderAction>
          </div>
        </div>
      </div>
      {/* E34: the logo-derived brand gradient is reserved for this primary
          task-creation action (guide §2.1) - the mockup's "New task" button. */}
      <button
        type="button"
        onClick={onNewTask}
        aria-label="New task"
        className="brand-gradient flex w-full items-center justify-center gap-1.5 rounded px-3 py-2 text-[12px] font-bold transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar"
      >
        <PlusIcon className="h-4 w-4" />
        New task
      </button>
    </div>
  );
}

function navButtonClass(active: boolean, variant: "desktop" | "mobile"): string {
  const base =
    "flex items-center gap-2 rounded-md text-[12px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar";
  const size = variant === "desktop" ? "w-full px-3 py-1.5" : "shrink-0 whitespace-nowrap px-3 py-1.5";
  const tone = active
    ? "bg-surface-hover text-tx1"
    : "text-tx2 hover:bg-surface-hover/70 hover:text-tx1";
  return `${base} ${size} ${tone}`;
}

interface ProjectSelectProps {
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  className?: string;
}

/** Project context switcher: "all" or a single project id. */
function ProjectSelect({
  projects,
  selectedProjectId,
  onSelectProject,
  className,
}: ProjectSelectProps) {
  const labelId = useId();
  return (
    <div className={className}>
      <label
        htmlFor={`project-context-${labelId}`}
        className="mb-1.5 block text-[11px] font-medium text-tx3"
      >
        Project
      </label>
      <select
        id={`project-context-${labelId}`}
        className={`${selectClass} w-full min-w-0`}
        value={selectedProjectId}
        onChange={(event) => onSelectProject(event.target.value)}
      >
        <option value="all">All projects</option>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export function DesktopSidebar({
  view,
  onNavigate,
  projects,
  tasks,
  selectedProjectId,
  onSelectProject,
  theme,
  onCycleTheme,
  service,
  onNewTask,
  onSearch,
  user,
  onSignOut,
}: SidebarProps) {
  // Planning group: expanded by default; stays expanded while a child view
  // is active (derived, no effect).
  const [planningOpen, setPlanningOpen] = useState(true);
  const planningActive = PLANNING_VIEWS.includes(view);
  const isPlanningOpen = planningOpen || planningActive;

  // Counts: the Tasks count reflects the current project context; the
  // Projects group shows per-project open counts (global - it is the
  // context switcher, so it is never itself scoped).
  const scoped =
    selectedProjectId === "all"
      ? tasks
      : tasks.filter((task) => task.projectId === selectedProjectId);
  const scopedOpen = scoped.filter((task) => task.status !== "done").length;
  const totalOpen = tasks.filter((task) => task.status !== "done").length;
  const openByProject = new Map<string, number>();
  for (const task of tasks) {
    if (task.status === "done" || task.projectId === null) continue;
    openByProject.set(task.projectId, (openByProject.get(task.projectId) ?? 0) + 1);
  }
  const connected = service.status === "ready";

  return (
    <aside className="sticky top-0 hidden h-dvh w-[216px] shrink-0 flex-col gap-4 border-r border-hairline bg-sidebar p-3 md:flex">
      <div className="px-1">
        <WorkspaceHeader onNewTask={onNewTask} onSearch={onSearch} />
      </div>
      <nav aria-label="Primary" className="flex flex-col gap-4">
        <div>
          <GroupLabel>Views</GroupLabel>
          <div className="flex flex-col gap-0.5">
            {NAV_ITEMS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => onNavigate(id)}
                aria-current={view === id ? "page" : undefined}
                className={navButtonClass(view === id, "desktop")}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {label}
                {id === "tasks" ? <CountTag count={scopedOpen} /> : null}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPlanningOpen((open) => !open)}
              aria-expanded={isPlanningOpen}
              className={navButtonClass(planningActive, "desktop")}
            >
              <GanttIcon className="h-4 w-4 shrink-0" />
              Planning
              <ChevronDownIcon
                className={`ml-auto h-3.5 w-3.5 text-tx3 transition-transform duration-150 ${isPlanningOpen ? "" : "-rotate-90"}`}
              />
            </button>
            {isPlanningOpen ? (
              <div className="ml-4 flex flex-col gap-0.5 border-l border-hairline pl-2">
                {PLANNING_ITEMS.map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onNavigate(id)}
                    aria-current={view === id ? "page" : undefined}
                    className={navButtonClass(view === id, "desktop")}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        <div>
          <GroupLabel>Projects</GroupLabel>
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => onSelectProject("all")}
              aria-pressed={selectedProjectId === "all"}
              className={navButtonClass(selectedProjectId === "all", "desktop")}
            >
              <FolderIcon className="h-4 w-4 shrink-0" />
              All projects
              <CountTag count={totalOpen} />
            </button>
            {projects.map((project) => (
              <button
                key={project.id}
                type="button"
                onClick={() => onSelectProject(project.id)}
                aria-pressed={selectedProjectId === project.id}
                className={navButtonClass(selectedProjectId === project.id, "desktop")}
              >
                <FolderIcon className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-left">{project.name}</span>
                <CountTag count={openByProject.get(project.id) ?? 0} />
              </button>
            ))}
          </div>
        </div>
      </nav>
      <div className="mt-auto flex flex-col gap-1.5 border-t border-hairline px-1 pt-3">
        <UserChip user={user} onSignOut={onSignOut} />
        <ThemeToggle theme={theme} onCycleTheme={onCycleTheme} />
        <div className="flex items-center gap-2 px-2 text-[10px] text-tx3" role="status">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${connected ? "bg-status-done" : "animate-pulse bg-status-paused"}`}
            aria-hidden="true"
          />
          {connected ? "Connected" : "Waiting for the service…"}
        </div>
        <p className="px-2 text-[10px] leading-4 text-tx4">N new task · 1–8 switch views</p>
      </div>
    </aside>
  );
}

export function MobileHeader({
  view,
  onNavigate,
  projects,
  selectedProjectId,
  onSelectProject,
  theme,
  onCycleTheme,
  onSearch,
}: SidebarProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-hairline bg-sidebar/95 backdrop-blur md:hidden">
      <div className="flex items-center gap-3 px-4 pt-3">
        <div className="flex shrink-0 items-center gap-2">
          <img
            src="/beanboss-mark.png"
            alt=""
            aria-hidden="true"
            className="h-14 w-14 shrink-0 rounded-xl"
          />
        </div>
        <ProjectSelect
          projects={projects}
          selectedProjectId={selectedProjectId}
          onSelectProject={onSelectProject}
          className="min-w-0 flex-1"
        />
      </div>
      <nav aria-label="Primary" className="flex gap-1 overflow-x-auto px-3 py-2">
        {[...NAV_ITEMS, ...PLANNING_ITEMS].map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => onNavigate(id)}
            aria-current={view === id ? "page" : undefined}
            className={navButtonClass(view === id, "mobile")}
          >
            <Icon className="h-4 w-4 shrink-0" />
            {label}
          </button>
        ))}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onSearch}
            aria-label="Search or jump to"
            title="Search or jump to"
            className="flex h-8 w-8 items-center justify-center rounded-md text-tx3 transition-colors duration-100 hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <SearchIcon className="h-4 w-4" />
          </button>
          <ThemeToggle theme={theme} onCycleTheme={onCycleTheme} />
        </div>
      </nav>
    </header>
  );
}