"use client";

import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { iconButtonLg } from "@/lib/styles";
import { XIcon } from "./icons";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

interface ModalProps {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  /** Element to focus when the dialog opens; falls back to the first focusable element. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Wider panel for content-heavy dialogs (the quick-create task modal). */
  wide?: boolean;
}

/**
 * Accessible modal dialog: labeled, Escape-to-close, focus trapped while open,
 * body scroll locked, and focus restored to the trigger on close.
 */
export function Modal({
  title,
  description,
  onClose,
  children,
  initialFocusRef,
  wide = false,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const initial =
      initialFocusRef?.current ?? panel?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? panel;
    initial?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const currentPanel = panelRef.current;
      if (!currentPanel) return;
      const focusable = Array.from(currentPanel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === currentPanel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown, true);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus();
    };
  }, [onClose, initialFocusRef]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/60" aria-hidden="true" onMouseDown={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`relative max-h-[90dvh] w-full overflow-y-auto rounded-t-lg border border-hairline bg-overlay shadow-pop outline-none sm:rounded-lg ${
          wide ? "sm:max-w-2xl" : "max-w-lg"
        }`}
      >
        <div className="flex items-start justify-between gap-4 border-b border-hairline px-4 py-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 id={titleId} className="truncate text-[13px] font-semibold tracking-tight text-tx1">
              {title}
            </h2>
            {description ? <p className="mt-0.5 text-[11px] text-tx3">{description}</p> : null}
          </div>
          <button type="button" className={iconButtonLg} onClick={onClose} aria-label="Close dialog" title="Close">
            <XIcon className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 py-5">{children}</div>
      </div>
    </div>
  );
}
