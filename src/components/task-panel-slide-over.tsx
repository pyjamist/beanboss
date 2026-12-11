"use client";

import { useEffect } from "react";
import type {
  ActivityEvent,
  CommentReaction,
  Label,
  Member,
  Project,
  Story,
  Task,
  TaskComment,
} from "@/lib/types";
import { TaskPanel } from "./task-panel";
import { type TaskPanelHandlers } from "./task-context-pane";

interface TaskPanelSlideOverProps {
  /** The open task (latest snapshot copy). */
  task: Task;
  /** Full task list (resolves prerequisites). */
  tasks: Task[];
  projects: Project[];
  stories: Story[];
  members: Member[];
  activities: ActivityEvent[];
  labels: Label[];
  comments: TaskComment[];
  reactions: CommentReaction[];
  /**
   * The shared mutation/navigation handlers (E27.3's TaskPanelHandlers) -
   * the same object the dashboard wires for the entity views.
   */
  panelHandlers: TaskPanelHandlers;
  /** Prerequisite/block/sub-task rows navigate the selection. */
  onOpenTask: (task: Task) => void;
  /** Clears the selection (the host's X and Esc both call this). */
  onClose: () => void;
}

/**
 * E29.1: the shared task slide-over - the Kanban board's right pane. A fixed
 * 420px host (role=region, aria-label="Task context" - the contract the
 * Dependencies node-click e2e check reads) around the full TaskPanel in
 * slideOver mode: properties, labels, sub-tasks, blocks, discussion,
 * activity, and the `⋯` Edit/Delete. The Timeline and Dependencies views now
 * reuse this exact pane instead of their old minimal static slide-over
 * (task-slide-over.tsx, deleted). Esc closes, guarded so a dialog or menu
 * owns Escape first (the board's former inline handler lives here now).
 */
export function TaskPanelSlideOver({
  task,
  onOpenTask,
  onClose,
  panelHandlers,
  ...panelProps
}: TaskPanelSlideOverProps) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      onClose();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      role="region"
      aria-label="Task context"
      className="fixed inset-y-0 right-0 z-40 w-[420px] max-w-[85vw] overflow-y-auto border-l border-hairline bg-surface px-[18px] pt-[18px] pb-6 shadow-pop"
    >
      <TaskPanel {...panelProps} {...panelHandlers} task={task} onOpenTask={onOpenTask} onClose={onClose} slideOver />
    </div>
  );
}
