"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { CheckIcon, ChevronDownIcon } from "./icons";

/**
 * Data-driven menu (PV §5.5 / ARCH §4): a trigger button + anchored panel.
 * Options carry their own label/icon/counts/check state - no child
 * registration, no refs outside ref callbacks. Keyboard: ↑/↓/Home/End/
 * Enter/Esc; focus returns to the trigger on close; outside click closes;
 * 150ms scale+fade in (globals.css .animate-menu).
 */

export interface MenuOption {
  label: string;
  onSelect?: () => void;
  disabled?: boolean;
  /** Inline reason rendered at the right (e.g. a blocked Done). */
  disabledReason?: string;
  checked?: boolean;
  icon?: ReactNode;
  /** Quiet right-aligned content (e.g. a count), before the check. */
  detail?: ReactNode;
  /** Group header, rendered above the first option of a new group. */
  group?: string;
  /**
   * Stay open after selection - multi-toggle menus (labels) where the user
   * picks several entries in one opening.
   */
  keepOpen?: boolean;
  /**
   * Render this option as a collapsible section header (a modern filter
   * popover): full-width row with a chevron; the `group` it names is
   * hidden while `collapsed` is true. Value options of the same group
   * render indented beneath the header.
   */
  sectionHeader?: boolean;
  collapsed?: boolean;
}

/** Whether a panel of the estimated height fits below y in the viewport. */
function fitsBelow(y: number, estimatedHeight: number): boolean {
  return y + estimatedHeight <= window.innerHeight;
}

export function Menu({
  button,
  buttonClassName = "",
  buttonLabel,
  buttonTitle,
  options,
  footer,
  align = "start",
  panelClassName = "w-56",
}: {
  /** Trigger content (icon + label). */
  button: ReactNode;
  buttonClassName?: string;
  /** Accessible name for the trigger. */
  buttonLabel: string;
  /** Native tooltip for icon-only triggers (the portal Tooltip can't stack
   *  above overlay surfaces - close/menu buttons live in z-40+ layers). */
  buttonTitle?: string;
  options: MenuOption[];
  /** Custom content pinned below the options (e.g. an inline create form);
   * outside the option keyboard cycle. */
  footer?: ReactNode;
  align?: "start" | "end";
  panelClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  /** Viewport anchor captured at open time (the panel is portaled). */
  const [anchor, setAnchor] = useState<{
    top: number;
    bottom: number;
    left: number;
    right: number;
    up: boolean;
    /** Flip to right-alignment when the panel would leave the viewport. */
    flip: boolean;
  } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const panelId = useId();

  /**
   * Section groups (E20.3, modern filter popover): options flagged
   * `sectionHeader` render as full-width rows (chevron + icon + label +
   * count badge); the value options of the same `group` render indented
   * beneath and stay hidden while the header's `collapsed` is true.
   */
  const sections = new Map<string, boolean>();
  options.forEach((option) => {
    if (option.sectionHeader && option.group) {
      sections.set(option.group, option.collapsed === true);
    }
  });
  const optionVisible = (option: MenuOption) =>
    !(!option.sectionHeader && option.group !== undefined && sections.get(option.group) === true);

  const close = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  const openMenu = useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Flip above the trigger when the panel would run past the viewport
    // bottom (row menus near the fold) - a panel that fits fully never
    // triggers the focus auto-scroll that would otherwise close it.
    const panelEstimate = 260;
    const up = !fitsBelow(rect.bottom, panelEstimate);
    // Flip horizontally when a start-aligned panel would run past the
    // viewport's right edge (e.g. the context panel's label picker) - a
    // menu that leaves the screen makes its right-side content (hover
    // details, counts) unreachable.
    const flip = rect.left + 240 > window.innerWidth;
    setAnchor({
      top: rect.bottom + 4,
      bottom: window.innerHeight - rect.top + 4,
      left: rect.left,
      right: window.innerWidth - rect.right,
      up,
      flip,
    });
    setOpen(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const checked = options.findIndex(
      (option) => option.checked && !option.disabled && optionVisible(option),
    );
    const first = options.findIndex((option) => !option.disabled && optionVisible(option));
    requestAnimationFrame(() => {
      panelRef.current?.focus();
      setActiveIndex(checked >= 0 ? checked : first);
    });
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    // The panel is portaled, so any scroll (page or list) desyncs the anchor.
    const openedAt = Date.now();
    function onScroll(event: Event) {
      if (event.target === panelRef.current) return; // the panel may scroll itself
      if (Date.now() - openedAt < 300) return; // ignore the initial focus auto-scroll
      setOpen(false);
    }
    function onResize() {
      setOpen(false);
    }
    // Document-level Escape (capture): the panel's focus lands in a rAF,
    // so an Esc pressed in the first frame after opening would otherwise
    // hit the trigger (which has no handler) and leave the menu open.
    function onKeydown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeydown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeydown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
    // `options` is intentionally excluded: the panel remounts on every
    // open, so the initial highlight only needs to reset at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function onPanelKeyDown(event: KeyboardEvent) {
    const enabled = options
      .map((option, index) => (option.disabled || !optionVisible(option) ? -1 : index))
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
        if (!option.keepOpen) close();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  let lastGroup: string | undefined;
  const rows: ReactNode[] = [];
  options.forEach((option, index) => {
    const active = activeIndex === index && !option.disabled;
    if (option.sectionHeader && option.group) {
      lastGroup = option.group;
      const collapsed = option.collapsed === true;
      rows.push(
        <div
          key={index}
          ref={(el) => {
            itemRefs.current[index] = el;
          }}
          role="menuitem"
          aria-expanded={collapsed ? "false" : "true"}
          className={`group flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-tx1 ${
            active ? "bg-surface-hover" : ""
          }`}
          onMouseEnter={() => setActiveIndex(index)}
          onClick={() => option.onSelect?.()}
        >
          <ChevronDownIcon
            aria-hidden
            className={`h-3 w-3 shrink-0 text-tx3 transition-transform duration-100 ${
              collapsed ? "-rotate-90" : ""
            }`}
          />
          {option.icon ? (
            <span className="flex h-4 w-4 shrink-0 items-center justify-center text-tx3">
              {option.icon}
            </span>
          ) : null}
          <span className="min-w-0 flex-1 truncate">{option.label}</span>
          {option.detail !== undefined ? (
            <span className="tabular shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-[10px] font-medium text-tx2">
              {option.detail}
            </span>
          ) : null}
        </div>,
      );
      return;
    }
    if (!optionVisible(option)) return;
    if (option.group) {
      const inSection = sections.has(option.group);
      if (option.group !== lastGroup && !inSection) {
        lastGroup = option.group;
        rows.push(<MenuLabel key={`group-${option.group}`}>{option.group}</MenuLabel>);
      }
      if (inSection) lastGroup = option.group;
    }
    const indented = option.group !== undefined && sections.has(option.group);
    rows.push(
      <div
        key={index}
        ref={(el) => {
          itemRefs.current[index] = el;
        }}
        role="menuitem"
        aria-disabled={option.disabled || undefined}
        aria-checked={option.checked ? "true" : undefined}
        // `group` enables hover-reveal details (e.g. the label picker's
        // delete action) that stay accessible but quiet at rest.
        className={`group flex items-center gap-2 ${
          indented ? "pl-7 pr-2.5" : "px-2.5"
        } py-1.5 text-[12px] ${
          option.disabled ? "text-tx4" : "text-tx1"
        } ${active ? "bg-surface-hover" : ""}`}
        onMouseEnter={() => {
          if (!option.disabled) setActiveIndex(index);
        }}
        onClick={() => {
          if (option.disabled) return;
          option.onSelect?.();
          if (!option.keepOpen) close();
        }}
      >
        {option.icon ? (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">
            {option.icon}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{option.label}</span>
        {option.detail !== undefined ? (
          <span className="tabular shrink-0 text-[11px] text-tx3">{option.detail}</span>
        ) : null}
        {option.disabledReason ? (
          <span className="shrink-0 text-[10px] text-tx4">{option.disabledReason}</span>
        ) : null}
        {option.checked && !option.disabled ? (
          <CheckIcon className="h-3.5 w-3.5 shrink-0 text-tx2" />
        ) : null}
      </div>,
    );
  });

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={buttonClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={buttonLabel}
        title={buttonTitle}
        onClick={() => (open ? close() : openMenu())}
      >
        {button}
      </button>
      {open && anchor
        ? createPortal(
            <div
              id={panelId}
              ref={panelRef}
              role="menu"
              tabIndex={-1}
              onKeyDown={onPanelKeyDown}
              // Portaled to <body>: the task list is overflow-hidden, so an
              // in-flow panel would clip; fixed positioning tracks the
              // trigger exactly (and closes on scroll, like a modern app).
              className={`animate-menu fixed z-50 max-h-[70vh] overflow-y-auto rounded-md border border-hairline bg-overlay py-1 shadow-pop outline-none ${
                anchor.up ? "origin-bottom" : ""
              } ${panelClassName}`}
              style={
                align === "end" || anchor.flip
                  ? anchor.up
                    ? { bottom: anchor.bottom, right: anchor.right }
                    : { top: anchor.top, right: anchor.right }
                  : anchor.up
                    ? { bottom: anchor.bottom, left: anchor.left }
                    : { top: anchor.top, left: anchor.left }
              }
            >
              {rows}
              {footer ? (
                <div className="border-t border-hairline pt-1">{footer}</div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1 pt-2 text-[10px] font-medium text-tx3">{children}</div>;
}