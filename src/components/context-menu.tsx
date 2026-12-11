"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { CheckIcon } from "./icons";

/**
 * Cursor-anchored context menu (E7.2): opened by right-clicking a task row.
 *
 * Deliberately a sibling of `Menu`, not a reuse: Menu is trigger-button
 * modelled (it owns its open state and anchors to a button rect), while a
 * context menu must open at the pointer with no trigger element. The option
 * model and the panel's visual language (hairline, overlay surface, group
 * labels, checked/disabled states) are shared so it reads as the same
 * component family.
 */
export interface ContextMenuOption {
  label: string;
  onSelect?: () => void;
  disabled?: boolean;
  /** Inline reason rendered at the right (e.g. a blocked Done). */
  disabledReason?: string;
  checked?: boolean;
  icon?: ReactNode;
  /** Group header, rendered above the first option of a new group. */
  group?: string;
  /** Rendered in the danger tone (Delete). */
  danger?: boolean;
}

export function ContextMenu({
  x,
  y,
  label,
  options,
  onClose,
}: {
  /** Pointer coordinates (clientX/clientY of the contextmenu event). */
  x: number;
  y: number;
  /** Accessible name for the menu. */
  label: string;
  options: ContextMenuOption[];
  onClose: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [activeIndex, setActiveIndex] = useState(-1);
  // The parent (Tasks view) owns the open state; every close path funnels
  // through here so the row unmounts the menu in the same tick.
  function close() {
    if (!open) return;
    setOpen(false);
    onClose();
  }
  const panelRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const first = options.findIndex((option) => !option.disabled);
    requestAnimationFrame(() => {
      panelRef.current?.focus();
      setActiveIndex(first);
    });
    function onPointerDown(event: MouseEvent) {
      if (panelRef.current?.contains(event.target as Node)) return;
      close();
    }
    // Document-level Escape (capture): same first-frame rationale as Menu.
    function onKeydown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    }
    // Cursor-anchored: any outside scroll desyncs the anchor (same as Menu).
    const openedAt = Date.now();
    function onScroll(event: Event) {
      if (event.target === panelRef.current) return;
      if (Date.now() - openedAt < 300) return;
      close();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeydown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeydown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function onPanelKeyDown(event: KeyboardEvent) {
    const enabled = options
      .map((option, index) => (option.disabled ? -1 : index))
      .filter((index) => index >= 0);
    if (enabled.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const position = enabled.indexOf(activeIndex);
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const nextPosition =
        position === -1
          ? delta === 1
            ? 0
            : enabled.length - 1
          : (position + delta + enabled.length) % enabled.length;
      const next = enabled[nextPosition];
      setActiveIndex(next);
      itemRefs.current[next]?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const next = event.key === "Home" ? enabled[0] : enabled[enabled.length - 1];
      setActiveIndex(next);
      itemRefs.current[next]?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const option = options[activeIndex];
      if (option && !option.disabled) {
        option.onSelect?.();
        close();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  // Clamp the panel inside the viewport (flip up/left when it would spill).
  const estW = 224;
  const estH = Math.min(options.length * 30 + 24, window.innerHeight * 0.7);
  const top = y + estH > window.innerHeight ? Math.max(8, y - estH) : y;
  const left = x + estW > window.innerWidth ? Math.max(8, x - estW) : x;

  let lastGroup: string | undefined;
  const rows: ReactNode[] = [];
  options.forEach((option, index) => {
    const active = activeIndex === index && !option.disabled;
    if (option.group && option.group !== lastGroup) {
      lastGroup = option.group;
      rows.push(
        <div key={`group-${option.group}`} className="px-2.5 pb-1 pt-2 text-[10px] font-medium text-tx3">
          {option.group}
        </div>,
      );
    }
    rows.push(
      <div
        key={index}
        ref={(el) => {
          itemRefs.current[index] = el;
        }}
        role="menuitem"
        aria-disabled={option.disabled || undefined}
        aria-checked={option.checked ? "true" : undefined}
        className={`flex items-center gap-2 px-2.5 py-1.5 text-[12px] ${
          option.disabled ? "text-tx4" : option.danger ? "text-danger" : "text-tx1"
        } ${active ? "bg-surface-hover" : ""}`}
        onMouseEnter={() => {
          if (!option.disabled) setActiveIndex(index);
        }}
        onClick={() => {
          if (option.disabled) return;
          option.onSelect?.();
          close();
        }}
      >
        {option.icon ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">{option.icon}</span>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{option.label}</span>
        {option.disabledReason ? (
          <span className="shrink-0 text-[10px] text-tx4">{option.disabledReason}</span>
        ) : null}
        {option.checked && !option.disabled ? (
          <CheckIcon className="h-3.5 w-3.5 shrink-0 text-tx2" />
        ) : null}
      </div>,
    );
  });

  if (!open) return null;
  return createPortal(
    <div
      id={panelId}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      ref={panelRef}
      onKeyDown={onPanelKeyDown}
      className="animate-menu fixed z-50 max-h-[70vh] w-56 overflow-y-auto rounded-md border border-hairline bg-overlay py-1 shadow-pop outline-none"
      style={{ top, left }}
    >
      {rows}
    </div>,
    document.body,
  );
}
