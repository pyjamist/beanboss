/**
 * Label color assignment (wire v1.1, E12.2).
 *
 * The palette is deliberately restrained (muted, modern-app-like) and every entry
 * satisfies the wire pattern `^#[0-9a-f]{6}$`. Assignment is deterministic:
 * a new label takes the first palette color no existing label uses; when the
 * palette is exhausted the name's hash picks one, so the same name always
 * gets the same color.
 */
import type { Label } from "./types";

export const LABEL_PALETTE: string[] = [
  "#e5484d", // red
  "#f76808", // orange
  "#d9730d", // amber
  "#46a758", // green
  "#008da6", // teal
  "#0091e0", // blue
  "#4c6ef5", // indigo
  "#9a6dcf", // purple
  "#e93d82", // pink
  "#6e56cf", // violet
];

const COLOR_PATTERN = /^#[0-9a-f]{6}$/;

function hashName(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return hash;
}

/**
 * Deterministic color for a new label: the first palette color not yet used
 * by `existing`; when every color is used, a stable hash of the name.
 */
export function nextLabelColor(existing: Label[], name: string): string {
  const used = new Set(existing.map((label) => label.color));
  const free = LABEL_PALETTE.find((color) => !used.has(color));
  if (free) return free;
  return LABEL_PALETTE[hashName(name.toLowerCase()) % LABEL_PALETTE.length];
}

/** True when the value satisfies the wire color pattern (for form feedback). */
export function isValidLabelColor(value: string): boolean {
  return COLOR_PATTERN.test(value);
}
