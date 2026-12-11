import type { ReactNode } from "react";
import { errorTextClass, labelClass } from "@/lib/styles";

interface FieldProps {
  /** Visible label text. */
  label: string;
  /** Marks the field required (renders the quiet danger asterisk). */
  required?: boolean;
  /** The control's id - the label is bound to it. */
  htmlFor: string;
  /** Inline validation error; when set it is announced via the control's
   *  aria-describedby (`<htmlFor>-error`). */
  error?: string;
  /** Quiet helper line, shown only when there is no error. */
  hint?: string;
  children: ReactNode;
  className?: string;
  /**
   * "stack" (default): label above the control (form columns).
   * "row": quiet left label + right control (Properties columns, matching the
   * task-definition page's property rows).
   */
  layout?: "stack" | "row";
}

const rowLabelClass = "w-24 shrink-0 text-[11px] text-tx3";

/**
 * Labeled form field (E18.1, debt D2): label + control + error/hint, the one
 * presentation the entity-definition page uses for its fields so label
 * sizing, required markers, and error placement never drift.
 */
export function Field({
  label,
  required = false,
  htmlFor,
  error,
  hint,
  children,
  className = "",
  layout = "stack",
}: FieldProps) {
  const asterisk = required ? (
    <span className="text-danger" aria-hidden="true">
      *
    </span>
  ) : null;
  const errorOrHint = error ? (
    <p id={`${htmlFor}-error`} className={`mt-1.5 ${errorTextClass}`}>
      {error}
    </p>
  ) : hint ? (
    <p className="mt-1.5 text-[11px] text-tx3">{hint}</p>
  ) : null;

  if (layout === "row") {
    return (
      <div className={`flex items-center gap-3 ${className}`}>
        <label htmlFor={htmlFor} className={rowLabelClass}>
          {label} {asterisk}
        </label>
        <div className="min-w-0 flex-1">
          {children}
          {errorOrHint}
        </div>
      </div>
    );
  }

  return (
    <div className={className}>
      <label htmlFor={htmlFor} className={labelClass}>
        {label} {asterisk}
      </label>
      <div className="mt-1.5">{children}</div>
      {errorOrHint}
    </div>
  );
}
