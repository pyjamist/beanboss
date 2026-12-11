import { statusLabel, type TaskStatus } from "@/lib/types";
import {
  StatusDoneIcon,
  StatusInProgressIcon,
  StatusPausedIcon,
  StatusTodoIcon,
} from "./icons";

/**
 * The single status primitive (PV 5.4): a 16px glyph in the status color.
 * Text labels stay neutral (`text-tx2`) - only the icon carries the hue.
 * `STATUS_META` is the one source of label/order/color for rows, menus,
 * the context panel, and the board.
 */
export const STATUS_ORDER: TaskStatus[] = ["todo", "in_progress", "paused", "done"];

export const STATUS_META: Record<TaskStatus, { label: string; colorClass: string }> = {
  todo: { label: statusLabel("todo"), colorClass: "text-status-todo" },
  in_progress: { label: statusLabel("in_progress"), colorClass: "text-status-in-progress" },
  paused: { label: statusLabel("paused"), colorClass: "text-status-paused" },
  done: { label: statusLabel("done"), colorClass: "text-status-done" },
};

export function StatusIcon({
  status,
  className = "h-4 w-4",
}: {
  status: TaskStatus;
  className?: string;
}) {
  const cls = `${STATUS_META[status].colorClass} shrink-0 ${className}`;
  switch (status) {
    case "todo":
      return <StatusTodoIcon className={cls} />;
    case "in_progress":
      return <StatusInProgressIcon className={cls} />;
    case "paused":
      return <StatusPausedIcon className={cls} />;
    case "done":
      return <StatusDoneIcon className={cls} />;
  }
}