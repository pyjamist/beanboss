"use client";

import { useMemo, useState } from "react";
import { displayKey } from "@/lib/ids";
import { keyChip } from "@/lib/styles";
import type {
  Member,
  Project,
  Story,
  Task,
  TaskStatus,
  Team,
} from "@/lib/types";
import { StatusIcon } from "./status-icon";
import {
  FolderIcon,
  ListTodoIcon,
  SearchIcon,
  TargetIcon,
  TeamIcon,
} from "./icons";

export type SearchTarget =
  | { kind: "task"; id: string; title: string; key: string; context: string; status: TaskStatus }
  | { kind: "project"; id: string; title: string; context: string }
  | { kind: "story"; id: string; title: string; context: string }
  | { kind: "person"; id: string; title: string; context: string };

interface SearchViewProps {
  /** The FULL workspace (search is global - not scoped to the selected
   *  project, per the user's "search across tasks, projects, stories,
   *  people" requirement). */
  tasks: Task[];
  projects: Project[];
  stories: Story[];
  members: Member[];
  teams: Team[];
  onNavigate: (target: SearchTarget) => void;
}

const MAX_PER_TYPE = 8;

function rank<T>(items: T[], keyOf: (item: T) => string, query: string): T[] {
  const q = query.toLowerCase();
  return items
    .filter((item) => keyOf(item).toLowerCase().includes(q))
    .sort((a, b) => {
      const ka = keyOf(a).toLowerCase();
      const kb = keyOf(b).toLowerCase();
      const startsA = ka.startsWith(q) ? 0 : 1;
      const startsB = kb.startsWith(q) ? 0 : 1;
      if (startsA !== startsB) return startsA - startsB;
      return ka.localeCompare(kb);
    })
    .slice(0, MAX_PER_TYPE);
}

/**
 * Global search results page (E9.3): a dedicated client view opened from the
 * sidebar "Search or jump to" action or ⌘K. Live mixed results grouped
 * Tasks / Projects / Stories / People - pure filtering over the snapshot, so
 * no backend/wire changes. j/k + Enter navigate (roving aria-activedescendant
 * on the input); Esc returns to the originating view (shell handler).
 */
export function SearchView({ tasks, projects, stories, members, teams, onNavigate }: SearchViewProps) {
  const [query, setQuery] = useState("");
  const [focusIdx, setFocusIdx] = useState(0);

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of projects) map.set(project.id, project.name);
    return map;
  }, [projects]);

  const results = useMemo(() => {
    const q = query.trim();
    if (q === "") return null;
    const taskTargets: SearchTarget[] = rank(tasks, (t) => `${t.title} ${displayKey(t.id, "BB")}`, q).map((t) => ({
      kind: "task",
      id: t.id,
      title: t.title,
      key: displayKey(t.id, "BB"),
      context: t.projectId ? (projectNameById.get(t.projectId) ?? "") : "",
      status: t.status,
    }));
    const projectTargets: SearchTarget[] = rank(projects, (p) => p.name, q).map((p) => ({
      kind: "project",
      id: p.id,
      title: p.name,
      context: `${tasks.filter((t) => t.projectId === p.id).length} tasks`,
    }));
    const storyTargets: SearchTarget[] = rank(stories, (s) => s.name, q).map((s) => ({
      kind: "story",
      id: s.id,
      title: s.name,
      context: `${tasks.filter((t) => t.storyId === s.id).length} tasks`,
    }));
    const personTargets: SearchTarget[] = rank(members, (o) => o.name, q).map((o) => ({
      kind: "person",
      id: o.id,
      title: o.name,
      context: o.teamIds
        .map((id) => teams.find((team) => team.id === id)?.name ?? "")
        .filter(Boolean)
        .join(", "),
    }));
    return { taskTargets, projectTargets, storyTargets, personTargets };
  }, [query, tasks, projects, stories, members, teams, projectNameById]);

  const flat: SearchTarget[] = useMemo(() => {
    if (results === null) return [];
    return [
      ...results.taskTargets,
      ...results.projectTargets,
      ...results.storyTargets,
      ...results.personTargets,
    ];
  }, [results]);

  const safeFocus = Math.min(focusIdx, Math.max(0, flat.length - 1));
  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "j" || event.key === "ArrowDown") {
      event.preventDefault();
      setFocusIdx((idx) => Math.min(idx + 1, Math.max(0, flat.length - 1)));
    } else if (event.key === "k" || event.key === "ArrowUp") {
      event.preventDefault();
      setFocusIdx((idx) => Math.max(idx - 1, 0));
    } else if (event.key === "Enter" && flat.length > 0) {
      event.preventDefault();
      onNavigate(flat[safeFocus]);
    }
  }

  let rowId = 0;

  function renderGroup(
    label: string,
    Icon: (props: { className?: string }) => React.ReactElement,
    targets: SearchTarget[],
  ) {
    if (targets.length === 0) return null;
    return (
      <section aria-label={label}>
        <header className="flex items-center gap-1.5 px-3 pb-1 pt-4 font-mono text-[10px] font-medium uppercase tracking-[0.075em] text-tx3">
          <Icon className="h-3.5 w-3.5" />
          {label}
          <span className="text-tx4">{targets.length}</span>
        </header>
        <ul role="list">
          {targets.map((target) => {
            const idx = rowId++;
            const focused = idx === safeFocus;
            const isTask = target.kind === "task";
            return (
              <li key={target.id}>
                <button
                  type="button"
                  id={`search-result-${idx}`}
                  onClick={() => onNavigate(target)}
                  onMouseMove={() => setFocusIdx(idx)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left transition-colors duration-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    focused ? "bg-surface-hover" : "hover:bg-surface-hover/60"
                  }`}
                >
                  {isTask ? (
                    <StatusIcon status={target.status} className="h-4 w-4 shrink-0" />
                  ) : (
                    <Icon className="h-4 w-4 shrink-0 text-tx3" />
                  )}
                  {isTask ? <span className={`${keyChip} shrink-0`}>{target.key}</span> : null}
                  <span className="min-w-0 truncate text-[12px] font-medium text-tx1">
                    {target.title}
                  </span>
                  {target.context ? (
                    <span className="min-w-0 shrink truncate text-[11px] text-tx3">
                      {target.context}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    );
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col pt-2">
      <div className="flex shrink-0 items-center gap-2.5 rounded-lg border border-hairline bg-surface px-3 py-2.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/30">
        <SearchIcon className="h-4 w-4 shrink-0 text-tx3" />
        <input
          id="search-page-input"
          type="text"
          autoFocus
          role="combobox"
          aria-expanded={flat.length > 0}
          aria-controls="search-results-list"
          aria-activedescendant={flat.length > 0 ? `search-result-${safeFocus}` : undefined}
          aria-label="Search tasks, projects, stories, people"
          placeholder="Search tasks, projects, stories, people…"
          className="min-w-0 flex-1 bg-transparent text-[12px] text-tx1 placeholder:text-tx4 focus:outline-none"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setFocusIdx(0);
          }}
          onKeyDown={onKeyDown}
        />
        {/* Guide §3.2: keyboard shortcuts are technical metadata — Geist Mono. */}
        <kbd className="hidden shrink-0 rounded border border-hairline bg-bg px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-tx3 sm:inline-block">
          esc
        </kbd>
      </div>

      <div id="search-results-list" className="min-h-0 flex-1 overflow-y-auto pb-6">
        {results === null ? (
          <div className="px-3 pt-10 text-center">
            <p className="text-[12px] text-tx3">
              Search across tasks, projects, stories, and people.
            </p>
            <p className="mt-1 text-[11px] text-tx4">
              Press <span className="tabular-nums">⌘K</span> anywhere to get here.
            </p>
          </div>
        ) : flat.length === 0 ? (
          <div className="px-3 pt-10 text-center">
            <p className="text-[12px] text-tx3">
              No results for <span className="font-medium text-tx2">“{query.trim()}”</span>
            </p>
          </div>
        ) : (
          <>
            {renderGroup("Tasks", ListTodoIcon, results.taskTargets)}
            {renderGroup("Projects", FolderIcon, results.projectTargets)}
            {renderGroup("Stories", TargetIcon, results.storyTargets)}
            {renderGroup("People", TeamIcon, results.personTargets)}
          </>
        )}
      </div>
    </div>
  );
}