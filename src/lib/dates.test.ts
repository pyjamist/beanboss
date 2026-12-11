import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  daysUntil,
  dayLabel,
  formatDay,
  formatDueDate,
  formatDurationSince,
  formatTimestamp,
  isWithinLast24h,
  isoAt,
  isoDateFromNow,
  parseLocalDate,
  relativeTime,
  toDateKey,
} from "./dates";

describe("parseLocalDate", () => {
  it("parses valid local calendar dates", () => {
    const date = parseLocalDate("2026-02-28");
    expect(date).not.toBeNull();
    expect(date?.getFullYear()).toBe(2026);
    expect(date?.getMonth()).toBe(1);
    expect(date?.getDate()).toBe(28);
    expect(parseLocalDate("2024-02-29")).not.toBeNull(); // leap day
  });

  it("rejects impossible calendar dates", () => {
    expect(parseLocalDate("2026-02-29")).toBeNull(); // 2026 is not a leap year
    expect(parseLocalDate("2026-04-31")).toBeNull();
    expect(parseLocalDate("2026-13-01")).toBeNull();
    expect(parseLocalDate("2026-00-10")).toBeNull();
  });

  it("rejects malformed values", () => {
    for (const value of ["", "26-02-28", "2026/02/28", "2026-2-8", "2026-02-08x", "20260208"]) {
      expect(parseLocalDate(value)).toBeNull();
    }
  });
});

describe("date keys and offsets", () => {
  it("formats local dates as zero-padded keys", () => {
    expect(toDateKey(new Date(2026, 0, 5))).toBe("2026-01-05");
    expect(toDateKey(new Date(2026, 11, 31))).toBe("2026-12-31");
  });

  it("isoDateFromNow produces real dates at the requested offset", () => {
    expect(isoDateFromNow(0)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(daysUntil(isoDateFromNow(0))).toBe(0);
    expect(daysUntil(isoDateFromNow(5))).toBe(5);
    expect(daysUntil(isoDateFromNow(-3))).toBe(-3);
    expect(isoDateFromNow(1) > isoDateFromNow(0)).toBe(true);
  });

  it("isoAt produces a parseable ISO datetime at the requested offset", () => {
    const value = isoAt(-1);
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
    const drift = Date.now() - new Date(value).getTime();
    expect(drift).toBeGreaterThan(3_500_000);
    expect(drift).toBeLessThan(3_700_000);
  });
});

describe("daysUntil / isWithinLast24h", () => {
  it("daysUntil is null for invalid dates", () => {
    expect(daysUntil("not-a-date")).toBeNull();
    expect(daysUntil("2026-02-30")).toBeNull();
  });

  it("isWithinLast24h only accepts recent, valid timestamps", () => {
    expect(isWithinLast24h(isoAt(0))).toBe(true);
    expect(isWithinLast24h(isoAt(-23))).toBe(true);
    expect(isWithinLast24h(isoAt(-25))).toBe(false);
    expect(isWithinLast24h("garbage")).toBe(false);
    expect(DAY_MS).toBe(86_400_000);
  });
});

describe("formatDueDate / formatTimestamp / dayLabel", () => {
  it("omits the year for the current year, includes it otherwise", () => {
    const currentYear = new Date().getFullYear();
    expect(formatDueDate(`${currentYear}-06-15`)).not.toMatch(/\d{4}/);
    expect(formatDueDate("2031-05-04")).toContain("2031");
  });

  it("returns unparseable values unchanged", () => {
    expect(formatDueDate("nope")).toBe("nope");
    expect(formatTimestamp("nope")).toBe("nope");
  });

  it("formats a valid timestamp to a human label", () => {
    expect(formatTimestamp(isoAt(0))).not.toBe(isoAt(0));
  });

  it("labels today, yesterday, older dates, and invalid input", () => {
    expect(dayLabel(isoAt(0))).toBe("Today");
    expect(dayLabel(isoAt(-24))).toBe("Yesterday");
    expect(dayLabel(isoAt(-72))).not.toMatch(/^(Today|Yesterday)$/);
    expect(dayLabel("garbage")).toBe("Unknown");
  });
});

describe("formatDay", () => {
  it("omits the year for the current year, includes it otherwise", () => {
    const currentYear = new Date().getFullYear();
    expect(formatDay(new Date(currentYear, 5, 15).toISOString())).not.toMatch(/\d{4}/);
    expect(formatDay(new Date(2031, 4, 4).toISOString())).toContain("2031");
  });

  it("returns unparseable values unchanged", () => {
    expect(formatDay("nope")).toBe("nope");
  });
});

describe("relativeTime", () => {
  it("returns 'unknown time' for invalid input", () => {
    expect(relativeTime("garbage")).toBe("unknown time");
  });

  it("maps recent past to minutes, hours, and days", () => {
    expect(relativeTime(isoAt(0))).toBe("just now");
    expect(relativeTime(isoAt(-1 / 60))).toBe("1m ago");
    expect(relativeTime(isoAt(-2))).toBe("2h ago");
    expect(relativeTime(isoAt(-30))).toBe("1d ago");
    expect(relativeTime(isoAt(-47))).toBe("2d ago");
  });

  it("falls back to an absolute timestamp after a week", () => {
    expect(relativeTime(isoAt(-200))).not.toMatch(/ago$/);
  });

  it("treats future timestamps as 'just now'", () => {
    expect(relativeTime(isoAt(1))).toBe("just now");
  });
});

describe("formatDurationSince", () => {
  const now = Date.now();
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const MIN = 60_000;
  const HOUR = 3_600_000;
  const DAY = 86_400_000;

  it("formats minute, hour, day, week, and month boundaries", () => {
    expect(formatDurationSince(ago(0), now)).toBe("0m");
    expect(formatDurationSince(ago(45 * MIN), now)).toBe("45m");
    expect(formatDurationSince(ago(59 * MIN), now)).toBe("59m");
    expect(formatDurationSince(ago(2 * HOUR), now)).toBe("2h");
    expect(formatDurationSince(ago(23 * HOUR), now)).toBe("23h");
    expect(formatDurationSince(ago(3 * DAY), now)).toBe("3d");
    expect(formatDurationSince(ago(6 * DAY), now)).toBe("6d");
    expect(formatDurationSince(ago(7 * DAY), now)).toBe("1w");
    expect(formatDurationSince(ago(20 * DAY), now)).toBe("2w");
    expect(formatDurationSince(ago(27 * DAY), now)).toBe("3w");
    expect(formatDurationSince(ago(34 * DAY), now)).toBe("4w");
    expect(formatDurationSince(ago(35 * DAY), now)).toBe("1mo");
    expect(formatDurationSince(ago(90 * DAY), now)).toBe("3mo");
  });

  it("clamps future timestamps and rejects invalid input", () => {
    expect(formatDurationSince(ago(-5 * MIN), now)).toBe("0m");
    expect(formatDurationSince("garbage", now)).toBe("—");
  });
});
