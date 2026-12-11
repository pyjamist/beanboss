"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";

export type ThemeChoice = "dark" | "light" | "system";

const THEME_STORAGE_KEY = "beanboss.theme";

function readStoredTheme(): ThemeChoice {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light") return stored;
  } catch {
    // storage unavailable - default to system
  }
  return "system";
}

function getStoredTheme(): ThemeChoice {
  return readStoredTheme();
}

function getServerTheme(): ThemeChoice {
  return "system";
}

function subscribeToTheme(callback: () => void): () => void {
  window.addEventListener("storage", callback);
  window.addEventListener("beanboss:theme-change", callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener("beanboss:theme-change", callback);
  };
}

/**
 * Color theme: "system" follows the OS preference; an explicit choice wins.
 * The choice lives in localStorage and is read through useSyncExternalStore
 * (the layout's preload script applies it before first paint, and storage
 * events keep other tabs in sync). The resolved value is mirrored onto
 * <html data-theme> by the effect here - moved verbatim from dashboard.tsx
 * (E1.1, no behavior change).
 */
export function useTheme(): { theme: ThemeChoice; cycleTheme: () => void } {
  const theme = useSyncExternalStore(subscribeToTheme, getStoredTheme, getServerTheme);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const resolved = theme === "system" ? (media.matches ? "light" : "dark") : theme;
      if (resolved === "light") {
        document.documentElement.setAttribute("data-theme", "light");
      } else {
        document.documentElement.removeAttribute("data-theme");
      }
    };
    apply();
    if (theme === "system") {
      media.addEventListener("change", apply);
      return () => media.removeEventListener("change", apply);
    }
    return undefined;
  }, [theme]);

  const cycleTheme = useCallback(() => {
    const next = theme === "system" ? "dark" : theme === "dark" ? "light" : "system";
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // storage unavailable - the theme still applies for this session
    }
    window.dispatchEvent(new Event("beanboss:theme-change"));
  }, [theme]);

  return { theme, cycleTheme };
}