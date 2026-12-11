"use client";

import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { MAX_SPLIT_RATIO, MIN_SPLIT_RATIO, SPLITTER_H_PX } from "@/lib/split-ratio";
import { useSplitRatio } from "@/lib/use-split-ratio";

/**
 * Horizontal split pane with a draggable separator (E27.1).
 *
 * The `top` and `bottom` regions each scroll independently. The ratio - the
 * top pane's share of the space excluding the handle - defaults to 40/60, is
 * clamped to 20–80% (and to per-pane minimum heights) and persists to the
 * shared `beanboss.splitRatio` key. The separator is keyboard-accessible
 * (arrows ±2%, Shift+arrows ±10%) and announces its value via the
 * `role="separator"` aria attributes.
 */
export function SplitPane({ top, bottom }: { top: ReactNode; bottom: ReactNode }) {
  // Hydration-safe via useSyncExternalStore (the use-row-display pattern):
  // the server snapshot is the default ratio; the stored ratio takes over
  // synchronously after mount, and storage events keep other tabs in sync.
  const { ratio, setRatio } = useSplitRatio();
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef({ y: 0, ratio: 0 });

  const apply = useCallback(
    (next: number) => {
      setRatio(next, containerRef.current?.clientHeight);
    },
    [setRatio],
  );

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStart.current = { y: e.clientY, ratio };
    setDragging(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const h = containerRef.current?.clientHeight ?? 0;
    if (h <= 0) return;
    apply(dragStart.current.ratio + (e.clientY - dragStart.current.y) / h);
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    if (e.key === "ArrowUp") {
      e.preventDefault();
      apply(ratio - step);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      apply(ratio + step);
    }
  };

  return (
    <div
      ref={containerRef}
      className={`flex h-full min-h-0 flex-col${dragging ? " select-none" : ""}`}
    >
      <div
        className={`shrink-0 overflow-y-auto${dragging ? " pointer-events-none" : ""}`}
        style={{ height: `calc(${ratio} * (100% - ${SPLITTER_H_PX}px))` }}
      >
        {top}
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
        aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
        aria-valuenow={Math.round(ratio * 100)}
        aria-label="Resize panes"
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
        style={{ height: SPLITTER_H_PX }}
        className="group flex shrink-0 cursor-row-resize touch-none items-center justify-center border-y border-hairline bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <div className="h-[3px] w-8 rounded-full bg-hairline-strong transition-colors group-hover:bg-tx4" />
      </div>
      <div
        className={`min-h-0 flex-1 overflow-y-auto${dragging ? " pointer-events-none" : ""}`}
      >
        {bottom}
      </div>
    </div>
  );
}