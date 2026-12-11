import { describe, expect, it } from "vitest";

import { nextNavIndex, prevNavIndex } from "./list-nav";

describe("list-nav (E7.2 row keyboard cursor)", () => {
  it("moves forward and wraps at the end", () => {
    expect(nextNavIndex(0, 5)).toBe(1);
    expect(nextNavIndex(3, 5)).toBe(4);
    expect(nextNavIndex(4, 5)).toBe(0);
  });

  it("moves backward and wraps at the start", () => {
    expect(prevNavIndex(1, 5)).toBe(0);
    expect(prevNavIndex(0, 5)).toBe(4);
    expect(prevNavIndex(3, 5)).toBe(2);
  });

  it("starts deterministically when there is no current index", () => {
    expect(nextNavIndex(-1, 5)).toBe(0);
    expect(prevNavIndex(-1, 5)).toBe(4);
  });

  it("handles a single row (both moves stay put)", () => {
    expect(nextNavIndex(0, 1)).toBe(0);
    expect(prevNavIndex(0, 1)).toBe(0);
    expect(nextNavIndex(-1, 1)).toBe(0);
    expect(prevNavIndex(-1, 1)).toBe(0);
  });

  it("returns -1 for an empty list regardless of current", () => {
    expect(nextNavIndex(-1, 0)).toBe(-1);
    expect(nextNavIndex(3, 0)).toBe(-1);
    expect(prevNavIndex(-1, 0)).toBe(-1);
    expect(prevNavIndex(3, 0)).toBe(-1);
  });
});
