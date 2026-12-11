"use client";

import { type ReactNode, useEffect } from "react";
import { blockingDependencyTitles } from "@/lib/tasks";
import type { Label, Task } from "@/lib/types";
import { EmptyState } from "./empty-state";
import { MarkdownText } from "./markdown-text";
import { InboxIcon, PanelRightIcon, PlusIcon, XIcon } from "./icons";
import { TaskRow } from "./task-row";

/**
 * E25: shared pieces of the list workbench - the right context pane shell
 * (the same responsive shape as the Tasks context panel), its toolbar
 * show/hide toggle, property rows, the pane's task section, and the 40px
 * header row rendered above every list view's data rows.
 */

/** Inset row focus ring (matches TaskRow's row-level ring). */
const focusRingInset =
  "focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-inset";

/** Row shell classes shared by all four list views (mirrors TaskRow). */
export const rowShellClass = (selected: boolean) =>
  `group relative flex cursor-default select-none flex-col outline-none ${focusRingInset} ${
    selected
      ? "bg-accent-soft before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent"
      : "hover:bg-surface-hover/60"
  }`;

/** Toggle a value in a multi-select array (filter state helper). */
export function toggleValue<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

/**
 * Toolbar pane toggle (E25): shows/hides the inline 420px context column.
 * Only meaningful at >=1100px (below that the pane is a slide-over that
 * follows the selection), so it is hidden on smaller screens.
 */
export function PaneToggleButton({
  open,
  onToggle,
  label,
}: {
  open: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-label={label}
      title={open ? "Hide context panel" : "Show context panel"}
      className={`hidden items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent min-[1100px]:inline-flex ${
        open
          ? "border-accent/40 bg-accent/10 text-tx1"
          : "border-hairline bg-surface text-tx2 hover:bg-surface-hover"
      }`}
      onClick={onToggle}
    >
      <PanelRightIcon className="h-3.5 w-3.5" />
      Panel
    </button>
  );
}

/**
 * The shared 420px right context pane (E25): an inline column at >=1100px
 * (rendered while `open`; a quiet hint until a row is selected) and, below
 * that, a fixed right slide-over that exists only while something is
 * selected - its close X (and Esc) clear the selection.
 */
export function ContextPane({
  label,
  noun,
  open,
  selected,
  onClose,
  children,
}: {
  label: string;
  /** Noun for the empty hint ("project", "story", "person"). */
  noun: string;
  open: boolean;
  selected: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  // Slide-over Esc (below 1100px only), guarded so a dialog or menu owns
  // Escape first.
  useEffect(() => {
    if (!selected) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (window.matchMedia("(min-width: 1100px)").matches) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, onClose]);

  // E26(b): the toggle controls the whole pane (the Tasks view's
  // `{paneOpen ? … : null}` shape) - previously a selected row kept the
  // pane rendered regardless of `open`, so the toggle did nothing in
  // Projects/Stories/People once something was selected. Below 1100px the
  // toggle button is hidden, so `open` stays true and the slide-over
  // (E3.3 AC6) is untouched.
  if (!open) return null;
  return (
    <aside
      role="complementary"
      aria-label={label}
      tabIndex={-1}
      className={`relative w-[420px] max-w-[85vw] shrink-0 overflow-y-auto border-l border-hairline bg-bg px-[18px] pt-[18px] pb-6 outline-none ${
        selected
          ? "fixed inset-y-0 right-0 z-40 shadow-pop min-[1100px]:static min-[1100px]:z-auto min-[1100px]:max-w-none min-[1100px]:shadow-none"
          : "hidden min-[1100px]:block"
      }`}
    >
      {selected ? (
        <>
          <button
            type="button"
            className="absolute right-3 top-3 z-10 rounded-md p-1 text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent min-[1100px]:hidden"
            aria-label={`Close ${label}`}
            title="Close panel"
            onClick={onClose}
          >
            <XIcon className="h-4 w-4" />
          </button>
          {children}
        </>
      ) : (
        <p className="text-[11px] leading-[18px] text-tx3">
          Select a {noun} to see its context.
        </p>
      )}
    </aside>
  );
}

/** Quiet label/value row for the pane's properties block. */
export function PropertyRow({
  label,
  value,
  title,
}: {
  label: string;
  value: ReactNode;
  title?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5" title={title}>
      <dt className="shrink-0 text-[11px] text-tx3">{label}</dt>
      <dd className="flex min-w-0 items-center justify-end gap-1.5 text-right text-[12px] text-tx1">
        {value}
      </dd>
    </div>
  );
}

/**
 * The pane's task section: "Tasks (N)" + compact rows. Read-only by default;
 * pass `selectedTaskId`/`onSelectTask` (E27.3) to make rows selectable into
 * the shared right task pane.
 */
export function PaneTaskList({
  tasks,
  allTasks,
  memberNameById,
  labelById,
  emptyText,
  selectedTaskId,
  onSelectTask,
}: {
  tasks: Task[];
  /** The full task set, for blocked-by resolution. */
  allTasks: Task[];
  memberNameById: Map<string, string>;
  labelById: Map<string, Label>;
  emptyText: string;
  selectedTaskId?: string;
  onSelectTask?: (task: Task) => void;
}) {
  return (
    <section className="mt-5">
      <h4 className="text-[11px] font-medium uppercase tracking-wide text-tx3">
        Tasks{tasks.length > 0 ? ` (${tasks.length})` : ""}
      </h4>
      {tasks.length === 0 ? (
        <div className="mt-2">
          <EmptyState compact icon={<InboxIcon className="h-4 w-4" />} text={emptyText} />
        </div>
      ) : (
        <ul className="mt-1.5 flex flex-col">
          {tasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              variant="compact"
              assigneeName={task.assigneeId ? memberNameById.get(task.assigneeId) : undefined}
              labels={task.labelIds
                .map((id) => labelById.get(id))
                .filter((label): label is Label => label !== undefined)}
              blockedByTitles={blockingDependencyTitles(task, allTasks)}
              selected={task.id === selectedTaskId}
              onSelect={onSelectTask ? () => onSelectTask(task) : undefined}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * E34: the entity bottom pane's properties rendered as a single row of
 * compact cards (the mockup .ent-meta as cards) - a tiny mono label over the
 * value, hairline card, flex-wrap so they reflow on narrow widths.
 */
export function PropertyCards({
  items,
}: {
  items: { label: string; value: ReactNode; title?: string }[];
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item) => (
        <div
          key={item.label}
          title={item.title}
          className="min-w-[92px] flex-1 rounded-md border border-hairline bg-surface/40 px-2.5 py-1.5"
        >
          <p className="font-mono text-[9px] font-medium uppercase tracking-[0.075em] text-tx4">
            {item.label}
          </p>
          <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-tx1">
            {item.value}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Primary pane action ("New task in this X") - compact inline (E34, mockup
 * .newtask): auto width, 11px, hairline surface button.
 */
export function PaneAction({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 py-1 text-[11px] font-medium text-tx2 transition-colors hover:border-hairline-strong hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <PlusIcon className="h-3.5 w-3.5" />
      {children}
    </button>
  );
}

/**
 * 40px header row (E25) above the data rows: 11px muted labels aligned to
 * the row cells. Callers mirror the row's flex layout (gap-2.5, pl-2/pr-2)
 * and hide a label with the same responsive classes as its cell.
 *
 * E26(c): the trailing 50px slot reserves the row's hover Edit/Delete action
 * span (2 × 24px iconButton + 2px gap). Without it the header's flex-1 title
 * label is wider than the row's, and every right-hand header label sits ~60px
 * to the right of its row cell. The parent's gap-2.5 supplies the matching
 * 10px before the slot.
 *
 * E39.7: the width is a prop because the reserve must match the ROW's cluster,
 * and a view whose rows render no trailing action at all (a Developer in
 * People) drops the slot entirely - `null`, so the gap goes with it.
 */
export function ListHeaderRow({
  children,
  trailingClassName = "w-[50px]",
}: {
  children: ReactNode;
  /** Width of the trailing reservation slot; `null` renders no slot. */
  trailingClassName?: string | null;
}) {
  return (
    <div className="flex h-8 items-center gap-2.5 border-b border-hairline pl-2 pr-2 font-mono text-[10px] uppercase tracking-[0.075em] text-tx3">
      {children}
      {trailingClassName === null ? null : (
        <span className={`${trailingClassName} shrink-0`} aria-hidden="true" />
      )}
    </div>
  );
}

/**
 * The trailing gutter a list ROW reserves for its hover-revealed actions
 * (E39.7 - the row-side twin of `ListHeaderRow`'s slot, and the reason the two
 * can never drift again).
 *
 * BACKLOG E25 pins the invariant: "header/row x-geometry identical in all four
 * views (harness, 3px tolerance)". It breaks the moment the row's action
 * cluster is CONDITIONAL while the header's reserve is not - which is exactly
 * what role-gating produces (a Developer's rows carry no Edit/Delete). So the
 * gutter is a fixed reservation that EVERY full row renders, right-aligned,
 * with only the permitted buttons inside it: two actions, one action, or none,
 * and the cells to its left never move.
 *
 * 50px = 2 × 24px iconButton + 2px gap. People's cluster is three controls
 * (role menu + Edit + Delete) at 4px gaps = 80px.
 */
export const ROW_ACTION_SLOT =
  "flex w-[50px] shrink-0 items-center justify-end gap-0.5";

/** People's three-control cluster (see ROW_ACTION_SLOT). */
export const ROW_ACTION_SLOT_WIDE =
  "flex w-[80px] shrink-0 items-center justify-end gap-1";

/**
 * The hover-reveal wrapper: opacity, never `display:none`, so the controls stay
 * in the accessibility tree and e2e-actionable at rest (the E2.4 contract).
 */
export const ROW_ACTION_REVEAL =
  "opacity-0 transition-opacity duration-[120ms] focus-within:opacity-100 group-hover:opacity-100";

/**
 * The pane's description block (E29.1): markdown preview through the shared
 * MarkdownText (E28.1) - project and story descriptions in the bottom panes
 * render headings, emphasis, lists, code, and safe links. Plain text renders
 * byte-identically to the old DescriptionText (E28.1 parity).
 */
export function PaneDescription({ text }: { text: string }) {
  return <MarkdownText text={text} className="mt-3" />;
}
