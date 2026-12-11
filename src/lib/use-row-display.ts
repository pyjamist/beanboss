"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  defaultRowDisplay,
  mergeRowDisplay,
  ROW_DISPLAY_STORAGE_KEY,
  saveRowDisplay,
  type DisplayColumnKey,
  type GroupingKey,
  type ListViewKey,
  type OrderingKey,
  type RowDisplay,
} from "./row-display";

/**
 * Task-list display preferences (E16.1), persisted to localStorage.
 *
 * Follows the use-theme pattern: the preference is read through
 * useSyncExternalStore so it is hydration-safe (the server/hydration snapshot
 * is the defaults; the stored value takes over synchronously after mount) and
 * storage events keep multiple tabs in sync. The snapshot is cached by the raw
 * stored string so getSnapshot returns a stable reference (React requires it).
 */

let cachedRaw: string | null = null;
let cachedValue: RowDisplay = defaultRowDisplay();

function getStoredDisplay(): RowDisplay {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(ROW_DISPLAY_STORAGE_KEY);
  } catch {
    raw = null; // storage unavailable — defaults
  }
  if (raw === null) raw = "";
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    try {
      cachedValue = raw === "" ? defaultRowDisplay() : mergeRowDisplay(JSON.parse(raw));
    } catch {
      cachedValue = defaultRowDisplay(); // corrupt stored value — defaults
    }
  }
  return cachedValue;
}

const SERVER_DISPLAY: RowDisplay = defaultRowDisplay();

function getServerDisplay(): RowDisplay {
  return SERVER_DISPLAY; // stable constant; hydration switches to the stored value post-mount
}

function subscribeToDisplay(callback: () => void): () => void {
  window.addEventListener("storage", callback);
  window.addEventListener("beanboss:row-display-change", callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener("beanboss:row-display-change", callback);
  };
}

function updateDisplay(update: (current: RowDisplay) => RowDisplay): void {
  const next = update(getStoredDisplay());
  saveRowDisplay(next, window.localStorage);
  window.dispatchEvent(new Event("beanboss:row-display-change"));
}

export function useRowDisplay() {
  const rowDisplay = useSyncExternalStore(
    subscribeToDisplay,
    getStoredDisplay,
    getServerDisplay,
  );

  const setColumn = useCallback((key: DisplayColumnKey, visible: boolean) => {
    updateDisplay((current) => ({
      ...current,
      columns: { ...current.columns, [key]: visible },
    }));
  }, []);
  const setGrouping = useCallback((grouping: GroupingKey) => {
    updateDisplay((current) => ({ ...current, grouping }));
  }, []);
  const setOrdering = useCallback((ordering: OrderingKey) => {
    updateDisplay((current) => ({ ...current, ordering }));
  }, []);
  const setShowCompleted = useCallback((showCompleted: boolean) => {
    updateDisplay((current) => ({ ...current, showCompleted }));
  }, []);
  const setShowSubTasks = useCallback((showSubTasks: boolean) => {
    updateDisplay((current) => ({ ...current, showSubTasks }));
  }, []);
  const setView = useCallback((view: ListViewKey) => {
    updateDisplay((current) => ({ ...current, view }));
  }, []);

  return {
    rowDisplay,
    setColumn,
    setGrouping,
    setOrdering,
    setShowCompleted,
    setShowSubTasks,
    setView,
  };
}
