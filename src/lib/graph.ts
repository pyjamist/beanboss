import { DAY_MS, isoDateFromNow, parseLocalDate, toDateKey } from "./dates";
import type { Task } from "./types";

/** One day on the chart: cumulative created and cumulative done. */
export interface GraphPoint {
  /** Day key (YYYY-MM-DD). */
  day: string;
  /** Tasks created on or before this day. */
  total: number;
  /** Done tasks whose completion (updated_at) is on or before this day. */
  done: number;
}

export interface Forecast {
  /** Day where the projection reaches the current total (YYYY-MM-DD). */
  projectedDay: string;
  /** Whole days from today to projectedDay (0 = today). */
  daysFromToday: number;
  /** Completions per day over the trailing window. */
  perDay: number;
}

export interface GraphModel {
  points: GraphPoint[];
  total: number;
  done: number;
  open: number;
  /** Completions per day over the trailing window; null when not computable. */
  velocityPerDay: number | null;
  forecast: Forecast | null;
  /** True when there is at least one task and none are open. */
  complete: boolean;
}

/** Trailing window for the velocity estimate (days). */
export const VELOCITY_WINDOW_DAYS = 14;
/** The chart always spans at least a week. */
export const MIN_SPAN_DAYS = 8;
/** Forecasts longer than a year are not rendered (shown as " - "). */
export const MAX_FORECAST_DAYS = 365;

const DAY = DAY_MS;

function dayKeyOf(iso: string): string | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : toDateKey(date);
}

function addDays(key: string, days: number): string {
  const date = parseLocalDate(key);
  return date ? toDateKey(new Date(date.getTime() + days * DAY)) : key;
}

function daysBetween(from: string, to: string): number {
  const a = parseLocalDate(from);
  const b = parseLocalDate(to);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / DAY);
}

/**
 * Build the project graph model (PV 4.9): day buckets from the earliest
 * creation to `today`, cumulative total/done series, trailing-window
 * velocity, and a forecast that extrapolates velocity to the current total.
 *
 * Completion timestamps are proxied by `updated_at` - the wire model has no
 * `completed_at` (D-E9). Pure function of its inputs (the `today` parameter
 * defaults to the real current date) so the view re-renders on every change
 * and tests are deterministic.
 */
export function buildGraph(tasks: Task[], today = isoDateFromNow(0)): GraphModel {
  const total = tasks.length;
  const done = tasks.filter((task) => task.status === "done").length;
  const open = total - done;
  const complete = total > 0 && open === 0;

  if (total === 0) {
    return {
      points: [],
      total,
      done,
      open,
      velocityPerDay: null,
      forecast: null,
      complete,
    };
  }

  let earliest = today;
  for (const task of tasks) {
    const created = dayKeyOf(task.createdAt);
    if (created !== null && created < earliest) earliest = created;
  }
  let start = earliest;
  if (daysBetween(start, today) < MIN_SPAN_DAYS - 1) {
    start = addDays(today, -(MIN_SPAN_DAYS - 1));
  }

  const createdDays = tasks
    .map((task) => dayKeyOf(task.createdAt))
    .filter((key): key is string => key !== null);
  const completedDays = tasks
    .filter((task) => task.status === "done")
    .map((task) => dayKeyOf(task.updatedAt))
    .filter((key): key is string => key !== null);

  const points: GraphPoint[] = [];
  for (let offset = 0; offset <= daysBetween(start, today); offset += 1) {
    const day = addDays(start, offset);
    points.push({
      day,
      total: createdDays.filter((key) => key <= day).length,
      done: completedDays.filter((key) => key <= day).length,
    });
  }

  // Trailing-window velocity: completions inside (today - W + 1 .. today].
  const windowStart = addDays(today, -(VELOCITY_WINDOW_DAYS - 1));
  const completedInWindow = completedDays.filter((key) => key > windowStart).length;
  const velocityPerDay =
    completedInWindow > 0 ? completedInWindow / VELOCITY_WINDOW_DAYS : null;

  let forecast: Forecast | null = null;
  if (!complete && velocityPerDay !== null && open > 0) {
    const daysNeeded = Math.ceil(open / velocityPerDay);
    if (daysNeeded <= MAX_FORECAST_DAYS) {
      forecast = {
        projectedDay: addDays(today, daysNeeded),
        daysFromToday: daysNeeded,
        perDay: velocityPerDay,
      };
    }
  }

  return { points, total, done, open, velocityPerDay, forecast, complete };
}