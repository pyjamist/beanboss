"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  saveSplitRatio,
  SPLIT_STORAGE_KEY,
} from "./split-ratio";

/**
 * Split-pane ratio (E27.1), persisted to the shared localStorage key.
 *
 * Follows the use-row-display/use-theme pattern: the ratio is read through
 * useSyncExternalStore so it is hydration-safe (the server/hydration snapshot
 * is the default; the stored value takes over synchronously after mount) and
 * storage events keep multiple tabs in sync. The snapshot is cached by the raw
 * stored string so getSnapshot returns a stable reference (React requires it).
 */

const RATIO_EVENT = "beanboss:split-ratio-change";

let cachedRaw: string | null = null;
let cachedValue: number = DEFAULT_SPLIT_RATIO;

function getStoredRatio(): number {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(SPLIT_STORAGE_KEY);
  } catch {
    raw = null; // storage unavailable — default
  }
  if (raw === null) raw = "";
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    // Non-numeric/corrupt values clamp back to the default.
    cachedValue = raw === "" ? DEFAULT_SPLIT_RATIO : clampSplitRatio(Number.parseFloat(raw));
  }
  return cachedValue;
}

function getServerRatio(): number {
  return DEFAULT_SPLIT_RATIO; // stable constant; hydration switches to the stored value post-mount
}

function subscribeToRatio(callback: () => void): () => void {
  window.addEventListener("storage", callback);
  window.addEventListener(RATIO_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(RATIO_EVENT, callback);
  };
}

/**
 * Returns the persisted top-pane ratio and a setter. The setter clamps to the
 * allowed range (and to per-pane minimums when a container height is given),
 * persists, and notifies other panes/tabs.
 */
export function useSplitRatio() {
  const ratio = useSyncExternalStore(subscribeToRatio, getStoredRatio, getServerRatio);

  const setRatio = useCallback((next: number, containerHeight?: number) => {
    const clamped = clampSplitRatio(next, containerHeight);
    saveSplitRatio(clamped, window.localStorage);
    window.dispatchEvent(new Event(RATIO_EVENT));
  }, []);

  return { ratio, setRatio };
}
