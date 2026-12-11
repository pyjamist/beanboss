"use client";

import type { ReactNode } from "react";

/**
 * Shared outer container for the Planning section views (E30.1).
 *
 * The Planning views (Kanban, Timeline, Dependencies - E33.1: the Graph view
 * moved into the Dashboard, leaving three) render inside this frame: a fixed
 * h-10 toolbar row (the view's filter dropdown, stats, chips, count) above a
 * `rounded-lg border-hairline shadow-board` container that owns the view
 * content. The toolbar height is identical in every view, so each view's
 * outer container starts at the same point, and the board shadow token -
 * subtler than `shadow-pop` - is the only elevation a Planning frame carries.
 * The content div is a determinate-height flex item, so its children can use
 * `h-full` for viewport-locked scroll surfaces (E33.2).
 */
export function PlanningFrame({
  toolbar,
  children,
}: {
  toolbar: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2">{toolbar}</div>
      <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-hairline bg-surface shadow-board">
        {children}
      </div>
    </div>
  );
}
