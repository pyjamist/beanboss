/**
 * Split-pane ratio (E27.1), persisted to localStorage.
 *
 * One shared ratio across the Projects/Stories/People list views: the top
 * pane (list) takes `ratio` of the available space, the bottom pane
 * (entity details) the rest. The splitter handle is SPLITTER_H_PX tall and
 * both panes keep a minimum height while resizing.
 */

export const SPLIT_STORAGE_KEY = "beanboss.splitRatio";

export const DEFAULT_SPLIT_RATIO = 0.4;
export const MIN_SPLIT_RATIO = 0.2;
export const MAX_SPLIT_RATIO = 0.8;
export const SPLITTER_H_PX = 13;
export const TOP_MIN_PX = 120;
export const BOTTOM_MIN_PX = 160;

/**
 * Clamp a ratio to [MIN, MAX], and - when a measured container height is
 * given - to that height so the top pane keeps TOP_MIN_PX and the bottom
 * keeps BOTTOM_MIN_PX (container bounds win on very short containers).
 * Non-finite input returns the default.
 */
export function clampSplitRatio(ratio: number, containerHeight?: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  let r = Math.min(Math.max(ratio, MIN_SPLIT_RATIO), MAX_SPLIT_RATIO);
  if (typeof containerHeight === "number" && containerHeight > 0) {
    const usable = containerHeight - SPLITTER_H_PX;
    if (usable > TOP_MIN_PX + BOTTOM_MIN_PX) {
      r = Math.max(r, TOP_MIN_PX / usable);
      r = Math.min(r, (usable - BOTTOM_MIN_PX) / usable);
    }
  }
  return r;
}

/** Read the stored ratio; missing or corrupt values return the default. */
export function loadSplitRatio(storage?: Storage): number {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(SPLIT_STORAGE_KEY);
    if (raw === null || raw === "") return DEFAULT_SPLIT_RATIO;
    return clampSplitRatio(Number.parseFloat(raw));
  } catch {
    return DEFAULT_SPLIT_RATIO;
  }
}

/** Persist the ratio; failures (e.g. private mode) are ignored. */
export function saveSplitRatio(ratio: number, storage?: Storage): void {
  try {
    (storage ?? globalThis.localStorage).setItem(SPLIT_STORAGE_KEY, String(ratio));
  } catch {
    /* storage unavailable */
  }
}