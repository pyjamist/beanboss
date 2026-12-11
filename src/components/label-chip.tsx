"use client";

import type { Label } from "@/lib/types";
import { XIcon } from "./icons";

/**
 * A label chip (E12.2): colored dot + name, 11px, hairline border - the
 * restrained modern-app treatment. `onRemove` renders the small × affordance
 * (row chips are read-only; form/panel chips are removable).
 */
export function LabelChip({
  label,
  onRemove,
}: {
  label: Label;
  onRemove?: () => void;
}) {
  return (
    <span
      title={label.name}
      className="inline-flex max-w-[128px] items-center gap-1.5 rounded border border-hairline bg-surface py-px pl-2 pr-1 text-[10px] leading-[18px] text-tx2"
    >
      <span
        aria-hidden
        className="h-[7px] w-[7px] shrink-0 rounded-full"
        style={{ backgroundColor: label.color }}
      />
      <span className="truncate">{label.name}</span>
      {onRemove ? (
        <button
          type="button"
          aria-label={`Remove ${label.name}`}
          title={`Remove ${label.name}`}
          onClick={onRemove}
          className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <XIcon className="h-2.5 w-2.5" />
        </button>
      ) : null}
    </span>
  );
}