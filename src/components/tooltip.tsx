"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const SHOW_DELAY_MS = 300;

interface TooltipProps {
  /** Text shown in the bubble. */
  label: string;
  /**
   * When set, the wrapper span is exposed to assistive tech as an image with
   * this name - for decorative icons that otherwise carry no semantics
   * (passive status/priority glyphs, avatars). Do not use when wrapping an
   * already-labelled interactive element.
   */
  ariaLabel?: string;
  /** Trigger element (icon, avatar, button). */
  children: ReactNode;
}

/**
 * Modern-app hover tooltip (E10.1).
 *
 * A real DOM node (`role="tooltip"`, e2e-assertable) portaled to
 * `document.body` with fixed positioning, so it is never clipped by the
 * scrolling list. Shows 300ms after hover (or keyboard focus), hides
 * immediately on unhover, and hides on scroll/resize (a stale anchor would
 * otherwise float over the wrong place). Token styling only: overlay
 * surface, hairline border, 12px text, pop shadow; `z-30` keeps it above
 * rows but below the slide-over (z-40) and menus/modals (z-50).
 */
export function Tooltip({ label, ariaLabel, children }: TooltipProps) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };

  const show = (event: { currentTarget: EventTarget & HTMLElement }) => {
    clear();
    const rect = event.currentTarget.getBoundingClientRect();
    timer.current = setTimeout(
      () => setPos({ x: rect.left + rect.width / 2, y: rect.top }),
      SHOW_DELAY_MS,
    );
  };

  const hide = () => {
    clear();
    setPos(null);
  };

  const visible = pos !== null;
  useEffect(() => {
    if (!visible) return;
    const onScroll = () => setPos(null);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", onScroll);
    };
  }, [visible]);

  // Cancel a pending show timer on unmount.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return (
    <span
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      className="inline-flex"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      {children}
      {pos
        ? createPortal(
            <span
              role="tooltip"
              aria-hidden="true"
              style={{ left: pos.x, top: pos.y - 8 }}
              className="pointer-events-none fixed z-30 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border border-hairline bg-overlay px-2 py-1 text-[11px] leading-4 text-tx1 shadow-pop"
            >
              {label}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}
