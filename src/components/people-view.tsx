"use client";

import { useMemo, useState } from "react";
import { formatDay, formatTimestamp } from "@/lib/dates";
import { buttonGhost, buttonPrimary, buttonSecondary, iconButton } from "@/lib/styles";
import { useCapabilities } from "@/lib/use-capabilities";
import type {
  Account,
  ActivityEvent,
  CommentReaction,
  Label,
  Member,
  MemberRole,
  Project,
  Story,
  Task,
  TaskComment,
  Team,
  Workspace,
} from "@/lib/types";
import { Avatar } from "./avatar";
import { RoleBadge } from "./badge";
import { EmptyState } from "./empty-state";
import {
  ListHeaderRow,
  PaneAction,
  PaneTaskList,
  PaneToggleButton,
  PropertyCards,
  ROW_ACTION_REVEAL,
  ROW_ACTION_SLOT_WIDE,
  rowShellClass,
  toggleValue,
} from "./list-pane";
import {
  FilterIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  SlidersIcon,
  TeamIcon,
  TrashIcon,
  XIcon,
} from "./icons";
import { Menu, type MenuOption } from "./menu";
import { SplitPane } from "./split-pane";
import {
  TaskContextPane,
  useTaskSlideOverEsc,
  type TaskPanelHandlers,
} from "./task-context-pane";
import { TaskPanel } from "./task-panel";

interface PeopleViewProps {
  teams: Team[];
  members: Member[];
  /**
   * The login accounts (GET /accounts). Not part of the workspace document -
   * §7 renders the linked login on the member row via `member.accountId`.
   */
  accounts: Account[];
  /** The workspace root block: §8's assignee control reads/writes it. */
  workspace: Workspace;
  /** Number of tasks assigned to each member, keyed by member id. */
  taskCounts: Map<string, number>;
  tasks: Task[];
  /** Workspace projects (TaskPanel's project resolution). */
  projects: Project[];
  /** Workspace stories (TaskPanel's story resolution). */
  stories: Story[];
  /** Workspace labels (E12.2) for the pane's task-row chips. */
  labels: Label[];
  /** Activity feed for the task pane's activity section. */
  activities: ActivityEvent[];
  /** Workspace comments + reactions (sliced for the selected task). */
  comments: TaskComment[];
  reactions: CommentReaction[];
  /** The shared task pane's mutation/navigation handlers (E27.4). */
  panelHandlers: TaskPanelHandlers;
  /** View search (E9.1): a member matches on name or team name. */
  search?: string;
  /** Search click-through (E9.3): the member row to select on mount. */
  initialSelectedMemberId?: string;
  /** Opens the shared entity definition page (E18.1); null = create. */
  onOpenTeamEditor: (team: Team | null) => void;
  onDeleteTeam: (team: Team) => void;
  onOpenMemberEditor: (member: Member | null) => void;
  onDeleteMember: (member: Member) => void;
  /**
   * §7: the role menu - `PATCH /members/{id}/role`. The server refuses a
   * self-change (flagged #9) and a demotion of the workspace assignee
   * (flagged #8); both answers surface verbatim as the error notice.
   */
  onChangeRole: (member: Member, role: MemberRole) => void;
  /** §8: the workspace-assignee control - `PATCH /workspaces/{id}`. */
  onSetWorkspaceAssignee: (memberId: string | null) => void;
  onNewTaskForMember: (assigneeId: string) => void;
}

/**
 * E27.4: People as a split-pane workbench (same accepted mockup geometry
 * as E27.3 Projects/Stories). The middle column is a SplitPane: the top
 * pane holds the list (toolbar, team section headers, member rows) and the
 * bottom pane the selected member's details. The right 420px column is the
 * shared task pane - the same TaskContextPane + TaskPanel as the Tasks
 * view - visible only while a task is selected in the bottom pane.
 *
 * E39.7 §7: the page is the **member directory** - every row carries the
 * role badge, the linked account login (via `member.accountId` → the
 * /accounts map; logins for everyone, hashes never), the capacity, the team
 * count and the assigned-task count, and the team grouping ends with a
 * **"No team"** group so a member with no membership is never invisible
 * (flagged #1/#3). §8 puts the workspace-assignee control in this header -
 * read by everyone, changed by Managers only. §6 gates every write control
 * on the role matrix (the server stays the enforcer).
 */
export function PeopleView({
  teams,
  members,
  accounts,
  workspace,
  taskCounts,
  tasks,
  projects,
  stories,
  labels,
  activities,
  comments,
  reactions,
  panelHandlers,
  search = "",
  initialSelectedMemberId,
  onOpenTeamEditor,
  onDeleteTeam,
  onOpenMemberEditor,
  onDeleteMember,
  onChangeRole,
  onSetWorkspaceAssignee,
  onNewTaskForMember,
}: PeopleViewProps) {
  // E39.7 §6: the entity-write + workspace-manage rows of the matrix.
  const caps = useCapabilities();
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedMemberId ?? null,
  );
  const [paneOpen, setPaneOpen] = useState(true);
  const [teamFilter, setTeamFilter] = useState<string[]>([]);
  const [grouping, setGrouping] = useState<"team" | "none">("team");
  const [ordering, setOrdering] = useState<"name" | "tasks">("name");

  const memberNameById = useMemo(
    () => new Map(members.map((member) => [member.id, member.name])),
    [members],
  );
  const labelById = useMemo(() => new Map(labels.map((label) => [label.id, label])), [labels]);
  const teamNameById = useMemo(() => new Map(teams.map((team) => [team.id, team.name])), [teams]);
  const memberTasksById = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.assigneeId) continue;
      const list = map.get(task.assigneeId) ?? [];
      list.push(task);
      map.set(task.assigneeId, list);
    }
    return map;
  }, [tasks]);

  // View search (E9.1): a member matches on their name or their team's name.
  const searchQuery = search.trim().toLowerCase();
  const searchedMembers =
    searchQuery === ""
      ? members
      : members.filter((member) => {
          const teamNames = member.teamIds
            .map((id) => teams.find((t) => t.id === id)?.name ?? "")
            .join(" ");
          return (
            member.name.toLowerCase().includes(searchQuery) ||
            teamNames.toLowerCase().includes(searchQuery)
          );
        });

  const teamCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const team of teams) {
      counts[team.id] = searchedMembers.filter((member) => member.teamIds.includes(team.id)).length;
    }
    return counts;
  }, [teams, searchedMembers]);

  const visible = useMemo(() => {
    const filtered =
      teamFilter.length === 0
        ? searchedMembers
        : searchedMembers.filter((member) => member.teamIds.some((id) => teamFilter.includes(id)));
    const sorted = [...filtered];
    if (ordering === "name") {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      sorted.sort(
        (a, b) =>
          (taskCounts.get(b.id) ?? 0) - (taskCounts.get(a.id) ?? 0) ||
          a.name.localeCompare(b.name),
      );
    }
    return sorted;
  }, [searchedMembers, teamFilter, ordering, taskCounts]);

  /** The teams rendered while grouped: filtered teams that keep visible
   *  members or match the search by name. */
  const visibleTeams = useMemo(() => {
    if (grouping === "none") return [];
    const visibleTeamIds = new Set(visible.flatMap((member) => member.teamIds));
    const base =
      teamFilter.length === 0 ? teams : teams.filter((team) => teamFilter.includes(team.id));
    return base.filter(
      (team) =>
        searchQuery === "" ||
        team.name.toLowerCase().includes(searchQuery) ||
        visibleTeamIds.has(team.id),
    );
  }, [grouping, visible, teamFilter, teams, searchQuery]);

  /** §7: the member with `team_ids == []` - the "No team" group (flagged #1). */
  const unteamedMembers = useMemo(
    () => visible.filter((member) => member.teamIds.length === 0),
    [visible],
  );

  /** §7: `member.accountId` → the login (the /accounts map). Null for a member
   *  with no account (they cannot sign in) - the row then shows an em-dash. */
  const loginById = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.login])),
    [accounts],
  );

  /** §8: the workspace assignee, resolved to its Member row (null = nobody
   *  holds the responsibility, or the assignee is no longer a member). */
  const workspaceAssignee = workspace.assigneeMemberId
    ? (members.find((member) => member.id === workspace.assigneeMemberId) ?? null)
    : null;

  /** §8: the "Change…" menu offers the manager-role members - the only role
   *  that may hold the responsibility (the server enforces it too). */
  const managerMembers = useMemo(
    () => members.filter((member) => member.role === "manager"),
    [members],
  );
  const assigneeOptions: MenuOption[] = useMemo(
    () => [
      ...managerMembers.map((member) => ({
        label: member.name,
        icon: <Avatar name={member.name} size="sm" />,
        checked: workspace.assigneeMemberId === member.id,
        onSelect: () => onSetWorkspaceAssignee(member.id),
      })),
      ...(managerMembers.length === 0
        ? [
            {
              label: "No Manager-role members yet",
              disabled: true,
              disabledReason: "Promote one first",
            },
          ]
        : []),
    ],
    [managerMembers, workspace.assigneeMemberId, onSetWorkspaceAssignee],
  );

  /** §7: one row's role menu. Your own row is inert (flagged #9 - the server
   *  refuses it too) with the reason inline; a Developer never gets the menu. */
  const roleOptions = (member: Member): MenuOption[] => {
    const self = caps.myMemberId === member.id;
    const reason = self ? "You can't change your own role" : undefined;
    return [
      {
        label: "Make Manager",
        icon: <ShieldIcon className="h-3.5 w-3.5" />,
        checked: member.role === "manager",
        disabled: !caps.changeRole(member.id),
        disabledReason: reason,
        onSelect: () => onChangeRole(member, "manager"),
      },
      {
        label: "Make Developer",
        icon: <TeamIcon className="h-3.5 w-3.5" />,
        checked: member.role === "developer",
        disabled: !caps.changeRole(member.id),
        disabledReason: reason,
        onSelect: () => onChangeRole(member, "developer"),
      },
    ];
  };

  const selected = selectedId ? (members.find((member) => member.id === selectedId) ?? null) : null;

  // E27.4: task selection for the shared right task pane. The task's home is
  // the bottom pane, so selecting a different member row clears it.
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const selectedTask = selectedTaskId
    ? (tasks.find((task) => task.id === selectedTaskId) ?? null)
    : null;
  const selectedComments = useMemo(
    () => (selectedTask ? comments.filter((comment) => comment.taskId === selectedTask.id) : []),
    [comments, selectedTask],
  );
  const selectedReactions = useMemo(() => {
    const ids = new Set(selectedComments.map((comment) => comment.id));
    return reactions.filter((reaction) => ids.has(reaction.commentId));
  }, [reactions, selectedComments]);
  // Esc closes the <1100px task slide-over (same dialog/menu guard as the
  // other split-pane views).
  useTaskSlideOverEsc(selectedTask !== null, () => setSelectedTaskId(null));

  const selectEntity = (id: string) => {
    setSelectedId(id);
    setSelectedTaskId(null);
  };

  const filterOptions: MenuOption[] = [
    { group: "Team", label: "All teams", checked: teamFilter.length === 0,
      keepOpen: true, onSelect: () => setTeamFilter([]), detail: searchedMembers.length },
    ...teams.map(
      (team): MenuOption => ({
        group: "Team",
        label: team.name,
        checked: teamFilter.includes(team.id),
        keepOpen: true,
        onSelect: () => setTeamFilter((current) => toggleValue(current, team.id)),
        detail: teamCounts[team.id] ?? 0,
      }),
    ),
  ];

  const displayOptions: MenuOption[] = [
    { group: "Grouping", label: "Team", checked: grouping === "team",
      onSelect: () => setGrouping("team") },
    { group: "Grouping", label: "None", checked: grouping === "none",
      onSelect: () => setGrouping("none") },
    { group: "Ordering", label: "Name", checked: ordering === "name",
      onSelect: () => setOrdering("name") },
    { group: "Ordering", label: "Most tasks", checked: ordering === "tasks",
      onSelect: () => setOrdering("tasks") },
  ];

  /**
   * One member row (shared by the grouped and flat layouts).
   *
   * E39.7 §7: name · role badge · linked login · teams (flat mode) · capacity
   * · assigned tasks, and - for a Manager only - the role menu plus the row's
   * Edit/Delete. Every write control is gated on the matrix; a Developer reads
   * the directory exactly as a Manager does.
   */
  const memberRow = (member: Member) => {
    const isSelected = selectedId === member.id;
    const count = taskCounts.get(member.id) ?? 0;
    const login = member.accountId ? loginById.get(member.accountId) : undefined;
    const teamNames =
      member.teamIds.map((id) => teamNameById.get(id)).filter(Boolean).join(", ") || "";
    const self = caps.myMemberId === member.id;
    return (
      <li
        key={member.id}
        tabIndex={0}
        data-member-id={member.id}
        aria-current={isSelected ? "true" : undefined}
        onClick={() => selectEntity(member.id)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.target === event.currentTarget) {
            event.preventDefault();
            selectEntity(member.id);
          }
        }}
        className={rowShellClass(isSelected)}
      >
        {/* E26(a): min-h-11 (44px), same shell as the other list rows. A fixed
            h-11 here collapses to content height: the row is a flex-col <li>
            with no fixed height and this div is flex-1 (flex-basis 0%), so the
            flex main size wins over the fixed height. min-height is the floor
            flexbox respects. */}
        <div className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 pl-2 pr-2">
          <Avatar name={member.name} size="sm" />
          {/* E26(a): TaskRow title spec (12px/500/18px). */}
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium leading-[18px] text-tx1">
            {member.name}
          </span>
          {/* §7: the role - always visible (it is the directory's headline
              fact and it is what every gated control keys off). The cell is a
              FIXED width so a "Manager" row and a "Developer" row put every
              later cell at the same x (the badge itself is content-sized);
              the header's Role label reserves the same width. */}
          <span className="w-16 shrink-0">
            <RoleBadge role={member.role} />
          </span>
          {/* §7: the linked login (mono, muted). Logins are quasi-public -
              hashes never leave the service. Absent = no account link. */}
          <span
            className="hidden w-28 shrink-0 truncate font-mono text-[10px] text-tx3 lg:block"
            title={login ?? "No linked account"}
          >
            {login ?? "—"}
          </span>
          {grouping === "none" && (
            <span
              className="hidden w-28 shrink-0 truncate text-[11px] text-tx2 lg:block"
              title={teamNames || undefined}
            >
              {teamNames || "No team"}
            </span>
          )}
          {/* §7: capacity (E35.1's field) - the planning input the timeline
              and the unused-capacity card both read. */}
          <span
            className="hidden w-12 shrink-0 text-right text-[11px] tabular-nums text-tx3 lg:block"
            title={`${member.capacityHoursPerDay} hours per day`}
          >
            {member.capacityHoursPerDay}h
          </span>
          <span
            className="hidden w-10 shrink-0 text-right text-[11px] tabular-nums text-tx3 md:block"
            title={`${count} tasks assigned`}
          >
            {count}
          </span>
          {/* §6/§7: the role menu + the row's Edit/Delete are Manager-only.
              All three sit in ONE fixed 80px right-aligned gutter
              (ROW_ACTION_SLOT_WIDE = 3 × 24px + 2 × 4px) - the same reservation
              ListHeaderRow makes above the rows, so a Manager's columns land
              under their labels. A Developer renders no gutter at all and the
              header drops its reserve (`trailingClassName` below), which is why
              the cluster cannot be conditional inside a fixed slot here.
              Your own row's role options are inert with the refusal inline
              (flagged #9). */}
          {caps.writeEntities ? (
            <span
              className={`${ROW_ACTION_SLOT_WIDE} ${ROW_ACTION_REVEAL}`}
              onClick={(event) => event.stopPropagation()}
            >
              <Menu
                buttonLabel={
                  self
                    ? `Change role of ${member.name} — you can't change your own role`
                    : `Change role of ${member.name}`
                }
                buttonTitle={self ? "You can't change your own role" : "Change role"}
                buttonClassName={iconButton}
                align="end"
                panelClassName="w-44"
                options={roleOptions(member)}
                button={<ShieldIcon className="h-3.5 w-3.5" />}
              />
              <button
                type="button"
                className={iconButton}
                title="Edit member"
                aria-label={`Edit member ${member.name}`}
                onClick={() => onOpenMemberEditor(member)}
              >
                <PencilIcon className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className={iconButton}
                title="Delete member"
                aria-label={`Delete member ${member.name}`}
                onClick={() => onDeleteMember(member)}
              >
                <TrashIcon className="h-3.5 w-3.5" />
              </button>
            </span>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1">
        <SplitPane
          top={
            <div className="px-4 pb-4 pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3 md:hidden">
            <h1 className="text-2xl font-semibold tracking-tight text-tx1">People</h1>
          </div>

          {/* §8: the workspace assignee. Read by everyone, changed by Managers
              only - the directory header is its natural home (the workspace is
              the directory's scope). The server's refusals (a non-Manager
              target, a cross-workspace write) surface verbatim as the error
              notice through the shared mutation path. */}
          <div className="mt-2 flex flex-wrap items-center gap-2 md:mt-0">
            <span className="text-[11px] text-tx3">Workspace assignee:</span>
            {workspaceAssignee ? (
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-tx1">
                <Avatar name={workspaceAssignee.name} size="xs" />
                {workspaceAssignee.name}
              </span>
            ) : (
              <span className="text-[12px] text-tx4">Nobody yet</span>
            )}
            {caps.manageWorkspace ? (
              <Menu
                buttonLabel="Change the workspace assignee"
                buttonTitle="Change the workspace assignee"
                buttonClassName={`${buttonSecondary} py-0.5 text-[11px]`}
                panelClassName="w-52"
                options={assigneeOptions}
                button={<>Change…</>}
              />
            ) : null}
          </div>

          {teams.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 md:mt-0">
              <Menu
                buttonLabel="Filter"
                buttonClassName={`${buttonSecondary} py-1 text-[11px]`}
                panelClassName="w-56"
                options={filterOptions}
                button={
                  <>
                    <FilterIcon className="h-3.5 w-3.5" />
                    Filter
                    {teamFilter.length > 0 ? (
                      <span className="tabular rounded bg-accent px-1.5 font-mono text-[10px] font-medium leading-4 text-accent-ink">
                        {teamFilter.length}
                      </span>
                    ) : null}
                  </>
                }
              />
              <Menu
                buttonLabel="Display"
                buttonClassName={`${buttonSecondary} py-1 text-[11px]`}
                panelClassName="w-60"
                options={displayOptions}
                button={
                  <>
                    <SlidersIcon className="h-3.5 w-3.5" />
                    Display
                  </>
                }
              />
              <PaneToggleButton
                open={paneOpen}
                onToggle={() => setPaneOpen((current) => !current)}
                label="Toggle task context panel"
              />
              {teamFilter.map((teamId) => {
                const name = teamNameById.get(teamId);
                if (!name) return null;
                return (
                  <span
                    key={teamId}
                    className="inline-flex items-center gap-1 rounded border border-hairline bg-surface py-0.5 pl-2.5 pr-1 text-[11px] text-tx2"
                  >
                    {name}
                    <button
                      type="button"
                      aria-label={`Clear team filter: ${name}`}
                      title={`Clear team filter: ${name}`}
                      className="flex h-4 w-4 items-center justify-center rounded text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      onClick={() =>
                        setTeamFilter((current) => current.filter((value) => value !== teamId))
                      }
                    >
                      <XIcon className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
              {teamFilter.length > 0 ? (
                <button type="button" className={buttonGhost} onClick={() => setTeamFilter([])}>
                  Clear filters
                </button>
              ) : null}
              <p className="tabular ml-auto text-[11px] text-tx3" aria-live="polite">
                Showing {visible.length} of {members.length}
              </p>
              {/* §6: entity writes (teams AND members) are Manager-only. */}
              {caps.writeEntities ? (
                <>
                  <button type="button" className={buttonGhost} onClick={() => onOpenTeamEditor(null)}>
                    <PlusIcon className="h-4 w-4" />
                    New team
                  </button>
                  <button
                    type="button"
                    className={buttonPrimary}
                    onClick={() => onOpenMemberEditor(null)}
                  >
                    <PlusIcon className="h-4 w-4" />
                    New member
                  </button>
                </>
              ) : null}
            </div>
          ) : null}

          {teams.length === 0 ? (
            <EmptyState
              className="mt-8"
              icon={<TeamIcon className="h-5 w-5" />}
              text="No teams yet"
              action={
                caps.writeEntities ? (
                  <button type="button" className={buttonPrimary} onClick={() => onOpenTeamEditor(null)}>
                    <PlusIcon className="h-4 w-4" />
                    New team
                  </button>
                ) : undefined
              }
            />
          ) : visible.length === 0 ? (
            <EmptyState
              className="mt-8"
              icon={<SearchIcon className="h-5 w-5" />}
              text={`No people or teams match “${search.trim()}”.`}
              action={
                <button type="button" className={buttonSecondary} onClick={() => setTeamFilter([])}>
                  Clear filters
                </button>
              }
            />
          ) : (
            <div className="mt-2.5">
              <ListHeaderRow
                trailingClassName={caps.writeEntities ? "w-[80px]" : null}
              >
                <span className="w-6 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">Name</span>
                {/* Mirrors the row's fixed-width role cell (w-16): the badge is
                    content-sized ("Manager" ≈ 51px, "Developer" ≈ 56px), so the
                    COLUMN - not the badge - carries the width and every row's
                    later cells land on the same x. */}
                <span className="w-16 shrink-0">Role</span>
                <span className="hidden w-28 shrink-0 lg:block">Login</span>
                {grouping === "none" && (
                  <span className="hidden w-28 shrink-0 lg:block">Team</span>
                )}
                <span className="hidden w-12 shrink-0 text-right lg:block">Capacity</span>
                <span className="hidden w-10 shrink-0 text-right md:block">Tasks</span>
              </ListHeaderRow>
              {grouping === "team" ? (
                <>
                  {visibleTeams.map((team) => {
                    const teamMembers = visible.filter((member) =>
                      member.teamIds.includes(team.id),
                    );
                    return (
                      <section key={team.id} aria-label={`Team ${team.name}`} className="group/team">
                        <div className="flex items-center gap-1.5 border-b border-hairline px-2.5 pb-1.5 pt-3 text-[11px] font-medium text-tx2">
                          <TeamIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="min-w-0 truncate">{team.name}</span>
                          <span className="tabular shrink-0 text-tx3">{teamMembers.length}</span>
                          {/* §6: team writes are Manager-only. */}
                          {caps.writeEntities ? (
                            <span
                              className="ml-auto flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/team:opacity-100 group-focus-within/team:opacity-100"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <button
                                type="button"
                                className={iconButton}
                                title="Edit team"
                                aria-label={`Edit team ${team.name}`}
                                onClick={() => onOpenTeamEditor(team)}
                              >
                                <PencilIcon className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                className={iconButton}
                                title="Delete team"
                                aria-label={`Delete team ${team.name}`}
                                onClick={() => onDeleteTeam(team)}
                              >
                                <TrashIcon className="h-3.5 w-3.5" />
                              </button>
                            </span>
                          ) : null}
                        </div>
                        {teamMembers.length === 0 ? (
                          <div className="border-b border-hairline px-2.5 py-2 text-[11px] text-tx3">
                            No members in this team yet.
                          </div>
                        ) : (
                          <ul className="divide-y divide-hairline">{teamMembers.map(memberRow)}</ul>
                        )}
                      </section>
                    );
                  })}
                  {/* §7 / flagged #1+#3: the "No team" group. A member with
                      `team_ids == []` is a first-class state, so the directory
                      must not hide them - they get their own section after the
                      teams (and the section disappears when the filter or the
                      search already excludes them). */}
                  {unteamedMembers.length > 0 ? (
                    <section aria-label="No team" className="group/team">
                      <div className="flex items-center gap-1.5 border-b border-hairline px-2.5 pb-1.5 pt-3 text-[11px] font-medium text-tx2">
                        <TeamIcon className="h-3.5 w-3.5 shrink-0" />
                        <span className="min-w-0 truncate">No team</span>
                        <span className="tabular shrink-0 text-tx3">{unteamedMembers.length}</span>
                      </div>
                      <ul className="divide-y divide-hairline">
                        {unteamedMembers.map(memberRow)}
                      </ul>
                    </section>
                  ) : null}
                </>
              ) : (
                <ul role="list" aria-label="People" className="divide-y divide-hairline">
                  {visible.map(memberRow)}
                </ul>
              )}
            </div>
          )}
            </div>
          }
          bottom={
            <div className="px-4 pb-6 pt-3">
              {selected ? (
                <>
                  {/* E34: mockup .ent-head — 16px display-font name + role + team. */}
                  <div className="flex items-center gap-2.5">
                    <Avatar name={selected.name} size="md" />
                    <h2 className="min-w-0 truncate font-display text-[16px] font-semibold tracking-tight text-tx1">
                      {selected.name}
                    </h2>
                    <RoleBadge role={selected.role} />
                    <span className="shrink-0 text-[11px] text-tx2">
                      {selected.teamIds.map((id) => teamNameById.get(id)).filter(Boolean).join(", ") || "No team"}
                    </span>
                  </div>
                  {/* §7: the linked login - shown for everyone (a member with
                      no account link cannot sign in, and the em-dash says so). */}
                  <p className="mt-1.5 font-mono text-[11px] text-tx3">
                    {selected.accountId
                      ? (loginById.get(selected.accountId) ?? "—")
                      : "No linked account"}
                  </p>
                  {/* E34: Properties as one row of compact cards (mockup .ent-meta). */}
                  <div className="mt-3">
                    <PropertyCards
                      items={[
                        { label: "Tasks", value: taskCounts.get(selected.id) ?? 0 },
                        {
                          label: "Capacity",
                          value: `${selected.capacityHoursPerDay}h/day`,
                          title: "Effective working hours per day (the timeline scales an estimate by it)",
                        },
                        {
                          label: "Created",
                          value: formatDay(selected.createdAt),
                          title: formatTimestamp(selected.createdAt),
                        },
                        {
                          label: "Updated",
                          value: formatDay(selected.updatedAt),
                          title: formatTimestamp(selected.updatedAt),
                        },
                      ]}
                    />
                  </div>
                  <PaneAction onClick={() => onNewTaskForMember(selected.id)}>
                    New task for {selected.name}
                  </PaneAction>
                  <PaneTaskList
                    tasks={memberTasksById.get(selected.id) ?? []}
                    allTasks={tasks}
                    memberNameById={memberNameById}
                    labelById={labelById}
                    emptyText={`No tasks are assigned to ${selected.name} yet.`}
                    selectedTaskId={selectedTaskId ?? undefined}
                    onSelectTask={(task) => setSelectedTaskId(task.id)}
                  />
                </>
              ) : (
                <p className="pt-10 text-center text-[11px] leading-[18px] text-tx3">
                  Select a member to see their details.
                </p>
              )}
            </div>
          }
        />
      </div>
      {/*
        E27.4: the shared right task pane - the same TaskContextPane +
        TaskPanel as the Tasks view. Visible only while a task is selected
        (default A, accepted mockup) and the Panel toggle is on; <1100px it
        is the same fixed slide-over (Esc closes it via the hook above).
      */}
      <TaskContextPane open={paneOpen && selectedTask !== null} selected={selectedTask !== null}>
        {selectedTask && (
          <TaskPanel
            task={selectedTask}
            tasks={tasks}
            projects={projects}
            stories={stories}
            members={members}
            activities={activities}
            labels={labels}
            comments={selectedComments}
            reactions={selectedReactions}
            onPostComment={panelHandlers.onPostComment}
            onToggleReaction={panelHandlers.onToggleReaction}
            onDeleteComment={panelHandlers.onDeleteComment}
            onTaskLabelChange={panelHandlers.onTaskLabelChange}
            onCreateLabel={panelHandlers.onCreateLabel}
            onDeleteLabel={panelHandlers.onDeleteLabel}
            onOpenTask={(next) => setSelectedTaskId(next.id)}
            onClose={() => setSelectedTaskId(null)}
            onEdit={panelHandlers.onEdit}
            onDelete={panelHandlers.onDelete}
          />
        )}
      </TaskContextPane>
    </div>
  );
}
