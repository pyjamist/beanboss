function startOfToday(): Date {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return now;
}

/** Parse a YYYY-MM-DD string as a local date, or null when it is not a real date. */
export function parseLocalDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/** Local calendar date (YYYY-MM-DD) offset by a number of days from today. */
export function isoDateFromNow(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return toDateKey(date);
}

/** ISO datetime offset by a number of hours from now (negative = past). */
export function isoAt(offsetHours: number): string {
  return new Date(Date.now() + offsetHours * 3_600_000).toISOString();
}

/** Format a Date as a local YYYY-MM-DD key. */
export function toDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

const DATE_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const DATE_FMT_YEAR = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const TIMESTAMP_FMT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** Format a YYYY-MM-DD due date, adding the year when it is not the current one. */
export function formatDueDate(value: string): string {
  const date = parseLocalDate(value);
  if (!date) return value;
  return date.getFullYear() === new Date().getFullYear()
    ? DATE_FMT.format(date)
    : DATE_FMT_YEAR.format(date);
}

/** Format an ISO datetime for display, e.g. "Nov 15, 2:42 PM". */
export function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return TIMESTAMP_FMT.format(date);
}

/**
 * Compact calendar day for an ISO datetime: "Nov 15", adding the year when it
 * is not the current one. Used by the Created/Updated display columns (E16.1).
 */
export function formatDay(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.getFullYear() === new Date().getFullYear()
    ? DATE_FMT.format(date)
    : DATE_FMT_YEAR.format(date);
}

/** Group label for an ISO datetime: "Today", "Yesterday", or a full date. */
export function dayLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  const today = startOfToday();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const key = toDateKey(date);
  if (key === toDateKey(today)) return "Today";
  if (key === toDateKey(yesterday)) return "Yesterday";
  return DATE_FMT_YEAR.format(date);
}

/** Compact relative time for recent past timestamps, e.g. "3h ago". */
export function relativeTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "unknown time";
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatTimestamp(value);
}

/**
 * Compact elapsed duration from an ISO timestamp to now: "0m" under a
 * minute, then "45m", "2h", "3d", "2w", and "3mo" (weeks until 34 days,
 * months after). Used for "Time in status" (E14.2). `nowMs` is injectable
 * for deterministic tests; negative (future) values clamp to "0m";
 * invalid input renders " - ".
 */
export function formatDurationSince(value: string, nowMs?: number): string {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return "—";
  const ms = Math.max(0, (nowMs ?? Date.now()) - time);
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 35) return `${Math.floor(days / 7)}w`;
  return `${Math.floor(days / 30)}mo`;
}

/** Whole days from today until a YYYY-MM-DD date (negative = overdue), or null when invalid. */
export function daysUntil(value: string): number | null {
  const date = parseLocalDate(value);
  if (!date) return null;
  return Math.round((date.getTime() - startOfToday().getTime()) / 86_400_000);
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/** True when an ISO timestamp falls within the last 24 hours. */
export function isWithinLast24h(value: string): boolean {
  const time = new Date(value).getTime();
  return !Number.isNaN(time) && Date.now() - time <= DAY_MS;
}
