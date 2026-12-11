"use client";

import { useId } from "react";
import type { KeyboardEvent, ReactNode } from "react";

interface ExpandableSectionProps {
  /** Whether the body is expanded. Controlled by the owning view. */
  open: boolean;
  /** Toggles the section (row click, Enter/Space on the row, existing paths). */
  onToggle: () => void;
  /** The trigger row content (the entity row itself). */
  trigger: ReactNode;
  /** Optional extra classes for the trigger wrapper (e.g. matching a card radius). */
  className?: string;
  /** Optional action shown above the body content (e.g. prefilled new task). */
  action?: ReactNode;
  /** Optional classes for the open-body wrapper (spacing, hairline, padding). */
  bodyClassName?: string;
  /** Body content (compact task list or empty state). */
  children: ReactNode;
}

/**
 * Shared drill-down container (E5.1, PV §4.5; closes debt D3).
 *
 * One expand/collapse mechanism for the Projects, Stories and People views:
 * a focusable trigger row (Enter/Space toggles; the row carries
 * `aria-expanded`/`aria-controls`) wrapping the entity row content, and a
 * body that is isolated from the trigger - clicks and keys inside the body
 * never toggle the section. State stays in the owning view; this primitive
 * is fully controlled. Inner interactive elements (Edit/Delete, hover
 * actions) keep their own stopPropagation, so they act without expanding.
 */
export function ExpandableSection({
  open,
  onToggle,
  trigger,
  className,
  action,
  bodyClassName,
  children,
}: ExpandableSectionProps) {
  const bodyId = useId();

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Only when the row itself is focused - inner buttons keep their own keys.
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onToggle();
    }
  }

  return (
    <div>
      <div
        tabIndex={0}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={onToggle}
        onKeyDown={handleKeyDown}
        className={`cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-accent ${className ?? "rounded-lg"}`}
      >
        {trigger}
      </div>
      {open ? (
        <div
          id={bodyId}
          className={bodyClassName}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {action}
          {children}
        </div>
      ) : null}
    </div>
  );
}
