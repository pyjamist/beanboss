/**
 * Shared class strings so buttons, fields, and controls stay visually
 * consistent (and keyboard-visible) across the app.
 *
 * BeanBoss UI Style Guide §5/§6: control radius 4px (the guide's default;
 * inputs stay at 6px within the 4–6px band), 12px control text, single
 * accent focus ring, motion via the 120–150ms tokens (reduced-motion safe).
 * Semantic tokens only (`accent`, `surface`, `hairline`, `tx1…4`) - never
 * raw colors.
 */

const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg";

const buttonBase = `inline-flex items-center justify-center gap-1.5 rounded text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${focusRing}`;

export const buttonPrimary = `${buttonBase} bg-accent px-3 py-1.5 text-accent-ink hover:bg-accent/90`;

/* The single primary brand action (guide §2.1): the logo gradient + deep indigo
 * ink (`.brand-gradient`). Reserved for the main task-creation commit - the
 * quick-create "Create task" button - not for every primary button. */
export const buttonBrand = `${buttonBase} brand-gradient px-3 py-1.5 font-semibold hover:opacity-90`;

export const buttonSecondary = `${buttonBase} border border-hairline bg-surface px-3 py-1.5 text-tx1 hover:border-hairline-strong hover:bg-surface-hover`;

export const buttonGhost = `${buttonBase} px-2 py-1.5 text-tx2 hover:bg-surface-hover hover:text-tx1`;

export const buttonDanger = `${buttonBase} bg-danger px-3 py-1.5 text-danger-ink hover:bg-danger/90`;

export const iconButton = `inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 ${focusRing}`;

/** 28px variant for toolbars and dialog headers (PV 5.3). */
export const iconButtonLg = `inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 ${focusRing}`;

export const fieldClass =
  "w-full rounded-md border border-hairline bg-surface px-3 py-1.5 text-[12px] text-tx1 placeholder:text-tx4 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent";

export const fieldInvalidClass = "border-danger/60 focus:border-danger focus:ring-danger/30";

/** Compact select (toolbar / inline contexts); form fields use `fieldClass`. */
export const selectClass =
  "rounded-md border border-hairline bg-surface px-2 py-1 text-[12px] text-tx1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent";

/** Form label (PV 5.1: 12px, sentence case, never uppercase). */
export const labelClass = "mb-1.5 block text-[11px] font-medium text-tx2";

/** Inline validation / error text. */
export const errorTextClass = "text-[11px] text-danger";

/**
 * Task/issue key (modern style: plain muted tabular text - no chip box).
 * Shared by list rows, board cards, drill-downs, and the dialog header;
 * the whole id selects at once for easy copy-paste.
 */
export const keyChip =
  "inline-flex max-w-full select-all truncate font-mono tabular text-[11px] font-medium tracking-[0.01em] text-tx3";
