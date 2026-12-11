import { describe, expect, it } from "vitest";
import {
  BOTTOM_MIN_PX,
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  loadSplitRatio,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  saveSplitRatio,
  SPLIT_STORAGE_KEY,
  SPLITTER_H_PX,
  TOP_MIN_PX,
} from "./split-ratio";

/** In-memory Storage stand-in for the pure load/save tests. */
class MemStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

describe("clampSplitRatio", () => {
  it("returns the default for non-finite input", () => {
    expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO);
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(DEFAULT_SPLIT_RATIO);
  });

  it("clamps to the [min, max] band", () => {
    expect(clampSplitRatio(0.05)).toBe(MIN_SPLIT_RATIO);
    expect(clampSplitRatio(0.95)).toBe(MAX_SPLIT_RATIO);
    expect(clampSplitRatio(0.55)).toBe(0.55);
  });

  it("keeps both panes at their minimums for a measured container", () => {
    const h = 500;
    const usable = h - SPLITTER_H_PX; // 487
    expect(clampSplitRatio(0.2, h)).toBeCloseTo(TOP_MIN_PX / usable, 5);
    expect(clampSplitRatio(0.8, h)).toBeCloseTo((usable - BOTTOM_MIN_PX) / usable, 5);
    expect(clampSplitRatio(0.4, h)).toBe(0.4);
  });
});

describe("loadSplitRatio", () => {
  it("returns the default when nothing is stored", () => {
    expect(loadSplitRatio(new MemStorage())).toBe(DEFAULT_SPLIT_RATIO);
  });

  it("returns the default for corrupt values", () => {
    const s = new MemStorage();
    s.setItem(SPLIT_STORAGE_KEY, "not-a-number");
    expect(loadSplitRatio(s)).toBe(DEFAULT_SPLIT_RATIO);
  });

  it("clamps stored values outside the band", () => {
    const s = new MemStorage();
    s.setItem(SPLIT_STORAGE_KEY, "0.95");
    expect(loadSplitRatio(s)).toBe(MAX_SPLIT_RATIO);
  });
});

describe("saveSplitRatio / loadSplitRatio", () => {
  it("round-trips a ratio through storage", () => {
    const s = new MemStorage();
    saveSplitRatio(0.62, s);
    expect(loadSplitRatio(s)).toBe(0.62);
    expect(s.getItem(SPLIT_STORAGE_KEY)).toBe("0.62");
  });
});