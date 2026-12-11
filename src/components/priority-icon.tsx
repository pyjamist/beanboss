import { priorityLabel, type TaskPriority } from "@/lib/types";

/**
 * The single priority primitive (PV 5.4): the ascending bar glyph.
 * 1/2/3 bars active for low/medium/high; inactive bars at 25% opacity.
 * `PRIORITY_META` is the one source of label/order/level for rows, menus,
 * and the context panel.
 */
export const PRIORITY_ORDER: TaskPriority[] = ["low", "medium", "high"];

export const PRIORITY_META: Record<TaskPriority, { label: string; level: number }> = {
  low: { label: priorityLabel("low"), level: 1 },
  medium: { label: priorityLabel("medium"), level: 2 },
  high: { label: priorityLabel("high"), level: 3 },
};

// Ascending bars, bottom-aligned (24px viewBox).
const BARS = [
  { x: 4.5, y: 13.5, h: 6 },
  { x: 10.5, y: 10.5, h: 9 },
  { x: 16.5, y: 7.5, h: 12 },
];

export function PriorityIcon({
  priority,
  className = "h-4 w-4 text-tx2",
}: {
  priority: TaskPriority;
  className?: string;
}) {
  const level = PRIORITY_META[priority].level;
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={`shrink-0 ${className}`}>
      {BARS.map((bar, i) => (
        <rect
          key={i}
          x={bar.x}
          y={bar.y}
          width="3"
          height={bar.h}
          rx="0.75"
          fill="currentColor"
          opacity={i < level ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}