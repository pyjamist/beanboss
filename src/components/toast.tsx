"use client";

import type { ReactNode } from "react";

import { iconButton } from "@/lib/styles";
import { AlertIcon, CheckIcon, XIcon } from "./icons";

export type ToastVariant = "success" | "error" | "waiting";

/**
 * The app's toast system (E6.1): quiet bottom-right toasts. Replaces the
 * top-center service banner and the bottom-center notice bar (the DOM
 * contracts for both are gone; bootstrap-check (a) reads the waiting
 * phrase from the toast, which carries the same `service.detail` string).
 *
 * Variants:
 *  - success / error - mutation feedback; 4s auto-dismiss + close button
 *  - waiting - the service-down state; state-driven, so it persists while
 *    the connection is down and disappears exactly when the snapshot lands
 *    (no auto-dismiss, no close button - it is a status, not a notice).
 *
 * The host is `aria-live="polite"` (one announcement region for all
 * toasts); entrance is a 150ms rise+fade (`bb-toast-in`), and the global
 * reduced-motion rule disables it for opted-out users.
 */
export function Toast({
  variant,
  message,
  detail,
  onDismiss,
}: {
  variant: ToastVariant;
  message: string;
  /** Optional trailing hint (e.g. the `npm run dev:api` code chip). */
  detail?: ReactNode;
  onDismiss?: () => void;
}) {
  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      className="animate-toast pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-lg border border-hairline-strong bg-overlay px-3.5 py-2.5 text-[13px] text-tx1 shadow-pop"
    >
      {variant === "success" ? (
        <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-status-done" aria-hidden="true" />
      ) : variant === "error" ? (
        <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
      ) : null}
      {variant === "waiting" ? (
        <span className="mt-1.5 h-2 w-2 shrink-0 animate-pulse rounded-full bg-info" aria-hidden="true" />
      ) : null}
      <div className="min-w-0 flex-1">
        <p className="leading-5">
          {message}
          {detail ? <span className="text-tx2"> {detail}</span> : null}
        </p>
      </div>
      {onDismiss ? (
        <button
          type="button"
          className={`${iconButton} h-6 w-6 shrink-0`}
          onClick={onDismiss}
          aria-label="Dismiss notification"
          title="Dismiss"
        >
          <XIcon className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

/**
 * The fixed bottom-right toast stack. Renders top-to-bottom in the given
 * order (waiting state first, then mutation feedback); the host itself is
 * the single polite live region.
 */
export function ToastHost({ toasts }: { toasts: ReactNode[] }) {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-[80] flex w-full max-w-sm flex-col items-end gap-2"
    >
      {toasts}
    </div>
  );
}
