"use client";

import { useEffect, type ReactNode } from "react";
import type { Label, ReactionEmoji, Task } from "@/lib/types";

/**
 * The mutation/navigation handlers a TaskPanel host needs (E27.3). One
 * object the dashboard wires once per view, so every view hosts the panel
 * with the same surface the Tasks workbench uses.
 */
export interface TaskPanelHandlers {
  onEdit: (task: Task) => void;
  onDelete: (task: Task) => void;
  onTaskLabelChange: (taskId: string, labelIds: string[]) => void;
  onCreateLabel: (name: string, color: string) => Promise<string | null>;
  onDeleteLabel: (label: Label) => void;
  onPostComment: (taskId: string, body: string, authorId: string) => void;
  onToggleReaction: (commentId: string, authorId: string, emoji: ReactionEmoji) => void;
  onDeleteComment: (commentId: string) => void;
}

/**
 * Slide-over Esc for task-pane hosts that don't run the workbench's own key
 * cascade (the entity views, E27.3): while a task is selected, Esc clears
 * the selection below 1100px (where the pane is the fixed slide-over) -
 * guarded so an open dialog or menu owns Escape first (the ContextPane
 * guard, mirrored).
 */
export function useTaskSlideOverEsc(enabled: boolean, onClose: () => void) {
  useEffect(() => {
    if (!enabled) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (window.matchMedia("(min-width: 1100px)").matches) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, onClose]);
}

/**
 * Shared task context pane shell (E27.2, extracted from the Tasks view -
 * byte-identical DOM).
 *
 * The Tasks workbench's right pane: a `role="complementary"` scroll region
 * that is the inline 420px column at >=1100px and detaches to a fixed right
 * slide-over below that (only while a task is selected, E3.3 AC6). The entity
 * views (E27.3/E27.4) host the same `TaskPanel` inside this same shell, so
 * every view's right pane is one component.
 *
 * - `open` (the view's Panel toggle): false unmounts the pane entirely.
 * - `selected`: true renders `children` (the TaskPanel) in the selected
 *   class set; false renders the static column with the select-a-task
 *   placeholder (hidden below 1100px).
 */
export function TaskContextPane({
  open,
  selected,
  children,
}: {
  open: boolean;
  selected: boolean;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      role="complementary"
      aria-label="Task context"
      tabIndex={-1}
      className={
        selected
          ? "fixed inset-y-0 right-0 z-40 w-[420px] max-w-[85vw] shrink-0 overflow-y-auto border-l border-hairline bg-surface px-[18px] pt-[18px] pb-6 shadow-pop min-[1100px]:static min-[1100px]:z-auto min-[1100px]:max-w-none min-[1100px]:shadow-none"
          : "hidden w-[420px] shrink-0 overflow-y-auto border-l border-hairline bg-surface px-[18px] pt-[18px] pb-6 min-[1100px]:block"
      }
    >
      {selected ? (
        children
      ) : (
        <p className="text-[11px] leading-[18px] text-tx3">
          Select a task to see its context.
        </p>
      )}
    </div>
  );
}
