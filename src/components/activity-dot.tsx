import type { ActivityType } from "@/lib/types";
import {
  CheckIcon,
  CommentIcon,
  FolderIcon,
  PencilIcon,
  PlusIcon,
  TargetIcon,
  TeamIcon,
  TrashIcon,
  ZapIcon,
  type IconProps,
} from "./icons";
import type { ComponentType } from "react";

/**
 * Tint mapping (PV 4.1/5.2): quiet 20px markers, semantic tokens only.
 * created = done tint, updated = warning tint, status change = accent,
 * deleted = danger, system = neutral.
 */
const CREATED = "bg-status-done/10 text-status-done";
const UPDATED = "bg-warning/10 text-warning";
const STATUS = "bg-accent/10 text-accent";
const DELETED = "bg-danger/10 text-danger";
const SYSTEM = "bg-tx3/10 text-tx3";

const CONFIG: Record<ActivityType, { Icon: ComponentType<IconProps>; className: string }> = {
  task_created: { Icon: PlusIcon, className: CREATED },
  task_updated: { Icon: PencilIcon, className: UPDATED },
  task_status_changed: { Icon: CheckIcon, className: STATUS },
  task_deleted: { Icon: TrashIcon, className: DELETED },
  task_commented: { Icon: CommentIcon, className: STATUS },
  project_created: { Icon: FolderIcon, className: CREATED },
  project_updated: { Icon: FolderIcon, className: UPDATED },
  project_deleted: { Icon: TrashIcon, className: DELETED },
  story_created: { Icon: TargetIcon, className: CREATED },
  story_updated: { Icon: TargetIcon, className: UPDATED },
  story_deleted: { Icon: TrashIcon, className: DELETED },
  team_created: { Icon: TeamIcon, className: CREATED },
  team_updated: { Icon: TeamIcon, className: UPDATED },
  team_deleted: { Icon: TrashIcon, className: DELETED },
  member_created: { Icon: TeamIcon, className: CREATED },
  member_updated: { Icon: TeamIcon, className: UPDATED },
  member_deleted: { Icon: TrashIcon, className: DELETED },
  system: { Icon: ZapIcon, className: SYSTEM },
};

/** Small tinted icon marker for one activity event. */
export function ActivityDot({ type }: { type: ActivityType }) {
  const { Icon, className } = CONFIG[type];
  return (
    <span
      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${className}`}
      aria-hidden="true"
    >
      <Icon className="h-3 w-3" />
    </span>
  );
}
