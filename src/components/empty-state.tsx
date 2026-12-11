import type { ReactNode } from "react";

interface EmptyStateProps {
  /**
   * A monochrome glyph, rendered muted (`text-tx3`). The caller sizes it:
   * `h-5 w-5` (20px) for full states, `h-4 w-4` (16px) for compact insets.
   */
  icon: ReactNode;
  /** The single line of copy. */
  text: string;
  /** Optional action (usually a button), rendered below the text. */
  action?: ReactNode;
  /** Compact: tighter padding for card/column insets (board, project card). */
  compact?: boolean;
  /** Extra classes (e.g. width/flex overrides). */
  className?: string;
}

/**
 * The one empty state (E6.3, PV §4.1): a quiet dashed hairline panel holding
 * a muted icon, one sentence, and an optional action. Used across every view
 * (no tasks, no matches, no projects/stories/teams, no activity) so the
 * treatment is consistent - icon + one line + optional action, no decoration.
 */
export function EmptyState({ icon, text, action, compact, className }: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center text-center ${
        compact
          ? "rounded-lg border border-dashed border-hairline px-3 py-4"
          : "rounded-lg border border-dashed border-hairline px-6 py-10"
      } ${className ?? ""}`}
    >
      <span className="text-tx3" aria-hidden="true">
        {icon}
      </span>
      <p className={`text-[13px] text-tx2 ${compact ? "mt-1.5" : "mt-3 font-medium"}`}>{text}</p>
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}
