"use client";

import { buttonPrimary } from "@/lib/styles";
import type { View } from "@/lib/types";
import { PlusIcon, SearchIcon } from "./icons";

/** Visible title per view; the topbar renders it as the view's h1. */
export const VIEW_TITLES: Record<View, string> = {
  dashboard: "Dashboard",
  tasks: "Tasks",
  projects: "Projects",
  stories: "Stories",
  kanban: "Kanban",
  people: "People",
  timeline: "Timeline",
  dependencies: "Dependencies",
  search: "Search",
};

interface TopbarProps {
  view: View;
  /** View-specific search text (E9.1); the shell owns the state. */
  search: string;
  onSearchChange: (value: string) => void;
  onNewTask: () => void;
}

/** Search placeholder per view (the input is hidden on the dashboard). */
const SEARCH_PLACEHOLDER: Record<View, string> = {
  dashboard: "",
  tasks: "Search tasks…",
  projects: "Search projects…",
  stories: "Search stories…",
  kanban: "Search tasks…",
  people: "Search people…",
  timeline: "Search tasks…",
  dependencies: "Search tasks…",
  search: "",
};

/**
 * 48px app topbar (E1.3, desktop only - `hidden md:flex`). E33.5 (user
 * feedback): the breadcrumb (`BeanBoss › [project] › view`) is replaced by
 * the view title alone - a larger, bolder `h1` (22px/700 in the Anybody
 * display face, tight tracking) that leads every view (the views keep an `md:hidden` h1 for mobile, so
 * exactly one h1 is in the tree at any width). The pinned project stays
 * visible in the sidebar (aria-pressed) - the topbar no longer duplicates
 * it. Right side: the view-specific search input (E9.1; hidden on the
 * dashboard) and the Tasks view's primary action.
 */
export function Topbar({ view, search, onSearchChange, onNewTask }: TopbarProps) {
  return (
    <header className="hidden h-12 shrink-0 items-center justify-between gap-4 border-b border-hairline px-6 md:flex lg:px-8">
      <h1 className="min-w-0 truncate font-display text-[22px] font-bold tracking-tight text-tx1">
        {VIEW_TITLES[view]}
      </h1>
      <div className="flex shrink-0 items-center gap-2">
        {view !== "dashboard" && view !== "search" ? (
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tx3" />
            <input
              id="filter-search"
              type="search"
              aria-label="Search"
              placeholder={SEARCH_PLACEHOLDER[view]}
              className="w-[220px] rounded-md border border-hairline bg-surface py-1 pl-8 pr-2 text-[12px] text-tx1 transition-colors duration-150 placeholder:text-tx4 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/40"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          </div>
        ) : null}
        {view === "tasks" ? (
          <button type="button" className={buttonPrimary} onClick={onNewTask}>
            <PlusIcon className="h-4 w-4" />
            New task
          </button>
        ) : null}
      </div>
    </header>
  );
}