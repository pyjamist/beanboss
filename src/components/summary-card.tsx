import type { ReactNode } from "react";

// E33.6: the five tone utilities (text-*/bg-*/15) are referenced through the
// maps below - keep the class strings literal so the Tailwind scanner sees
// them (the `--color-success` alias they rely on lives in globals.css @theme).

/** E33.6: the dashboard metric tones - tinted icon chip + value color. */
export type SummaryTone = "info" | "accent" | "success" | "warning" | "danger";

// Complete literal class strings per tone (Tailwind scans these verbatim).
// Contrast: every tone value passes 4.5:1 on the tile surface in both themes
// (measured in the E33.6 gate); the 15% tint chip keeps the icon at the same
// token hue.
const TONE_CHIP_CLASS: Record<SummaryTone, string> = {
  info: "bg-info/15 text-info",
  accent: "bg-accent/15 text-accent",
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  danger: "bg-danger/15 text-danger",
};

const TONE_VALUE_CLASS: Record<SummaryTone, string> = {
  info: "text-info",
  accent: "text-accent",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};

interface SummaryCardProps {
  label: string;
  value: string;
  sub: string;
  /** 16px glyph - monochrome at right, or inside a 28px tinted chip when a
      tone is set. */
  icon: ReactNode;
  /** Optional metric color (E33.6): tinted icon chip + tone-colored value. */
  tone?: SummaryTone;
}

/**
 * The dashboard stat tile (E6.2, PV §4.1): quiet hairline tile - 12px
 * sentence-case label, 22px/600 tabular value, 12px muted sub, and a 16px
 * monochrome icon at right (the colored icon chips are gone). The DOM is
 * load-bearing: the e2e summary contract finds the card as
 * `getByText(label, exact).locator("xpath=../..")` and reads the value + sub
 * from it, so the label stays exactly two levels below the card and the value
 * renders as its own line (the "Open tasks" `\n0\n` check).
 */
export function SummaryCard({ label, value, sub, icon, tone }: SummaryCardProps) {
  return (
    <div className="rounded-md border border-hairline bg-surface/40 px-4 py-3.5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12px] font-medium text-tx2">{label}</p>
        {tone ? (
          <span
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${TONE_CHIP_CLASS[tone]}`}
            aria-hidden="true"
          >
            {icon}
          </span>
        ) : (
          <span className="shrink-0 text-tx3" aria-hidden="true">
            {icon}
          </span>
        )}
      </div>
      <p
        className={`mt-2 text-[22px] font-semibold tracking-tight tabular-nums ${
          tone ? TONE_VALUE_CLASS[tone] : "text-tx1"
        }`}
      >
        {value}
      </p>
      <p className="mt-1 text-[12px] text-tx3">{sub}</p>
    </div>
  );
}
