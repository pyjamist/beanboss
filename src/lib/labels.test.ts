import { describe, expect, it } from "vitest";
import { LABEL_PALETTE, isValidLabelColor, nextLabelColor } from "./labels";
import type { Label } from "./types";

function label(name: string, color: string): Label {
  return { id: `label-${name.toLowerCase()}`, name, color };
}

describe("LABEL_PALETTE", () => {
  it("every entry satisfies the wire color pattern", () => {
    for (const color of LABEL_PALETTE) {
      expect(isValidLabelColor(color)).toBe(true);
    }
  });

  it("has no duplicate colors", () => {
    expect(new Set(LABEL_PALETTE).size).toBe(LABEL_PALETTE.length);
  });
});

describe("nextLabelColor", () => {
  it("assigns the first palette color when nothing is used", () => {
    expect(nextLabelColor([], "Bug")).toBe(LABEL_PALETTE[0]);
  });

  it("skips colors already used by existing labels", () => {
    const existing = [label("A", LABEL_PALETTE[0]), label("B", LABEL_PALETTE[1])];
    expect(nextLabelColor(existing, "C")).toBe(LABEL_PALETTE[2]);
  });

  it("falls back to a name hash when the palette is exhausted", () => {
    const exhausted: Label[] = LABEL_PALETTE.map((color, i) => label(`L${i}`, color));
    const first = nextLabelColor(exhausted, "Overflow");
    expect(isValidLabelColor(first)).toBe(true);
    expect(LABEL_PALETTE).toContain(first);
    // Deterministic: the same name always resolves to the same color.
    expect(nextLabelColor(exhausted, "Overflow")).toBe(first);
  });

  it("hash fallback is case-insensitive", () => {
    const exhausted: Label[] = LABEL_PALETTE.map((color, i) => label(`L${i}`, color));
    expect(nextLabelColor(exhausted, "Bug")).toBe(nextLabelColor(exhausted, "bug"));
  });
});
