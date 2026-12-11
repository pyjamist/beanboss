import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown, safeHref } from "./markdown";

describe("safeHref", () => {
  it("allows http(s), mailto, and relative URLs", () => {
    expect(safeHref("https://example.com/x?q=1")).toBe("https://example.com/x?q=1");
    expect(safeHref("http://example.com")).toBe("http://example.com");
    expect(safeHref("mailto:neo@example.com")).toBe("mailto:neo@example.com");
    expect(safeHref("/docs/page")).toBe("/docs/page");
    expect(safeHref("docs/page")).toBe("docs/page");
  });

  it("rejects dangerous schemes (javascript:, data:, vbscript:)", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("JAVASCRIPT:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,<script>")).toBeNull();
    expect(safeHref("vbscript:msgbox(1)")).toBeNull();
    expect(safeHref("")).toBeNull();
  });
});

describe("parseInline", () => {
  it("parses bold, italic, inline code, and merges adjacent text", () => {
    const nodes = parseInline("a **bold** and *it* and `code` end");
    expect(nodes).toEqual([
      { type: "text", text: "a " },
      { type: "bold", children: [{ type: "text", text: "bold" }] },
      { type: "text", text: " and " },
      { type: "italic", children: [{ type: "text", text: "it" }] },
      { type: "text", text: " and " },
      { type: "code", text: "code" },
      { type: "text", text: " end" },
    ]);
  });

  it("parses a safe link and downgrades an unsafe one to plain text", () => {
    expect(parseInline("[docs](https://example.com)")).toEqual([
      { type: "link", text: "docs", href: "https://example.com" },
    ]);
    expect(parseInline("[x](javascript:alert(1))")).toEqual([{ type: "text", text: "x" }]);
  });

  it("treats code span contents literally (no emphasis inside)", () => {
    expect(parseInline("`**not bold**`")).toEqual([{ type: "code", text: "**not bold**" }]);
  });

  it("honours backslash escapes", () => {
    expect(parseInline("a \\*literal\\* b")).toEqual([{ type: "text", text: "a *literal* b" }]);
  });

  it("leaves unbalanced markers as literal text", () => {
    expect(parseInline("2 * 3 ** 4")).toEqual([{ type: "text", text: "2 * 3 ** 4" }]);
  });
});

describe("parseMarkdown blocks", () => {
  it("parses headings at levels 1–3", () => {
    expect(parseMarkdown("# One\n## Two\n### Three")).toEqual([
      { type: "heading", level: 1, children: [{ type: "text", text: "One" }] },
      { type: "heading", level: 2, children: [{ type: "text", text: "Two" }] },
      { type: "heading", level: 3, children: [{ type: "text", text: "Three" }] },
    ]);
  });

  it("keeps plain text as a single paragraph with its lines intact", () => {
    const blocks = parseMarkdown("line one\nline two\n\npara two");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({
      type: "paragraph",
      lines: [
        [{ type: "text", text: "line one" }],
        [{ type: "text", text: "line two" }],
      ],
    });
    expect((blocks[1] as { lines: unknown[] }).lines).toHaveLength(1);
  });

  it("parses unordered and ordered lists, split by type", () => {
    const blocks = parseMarkdown("- a\n- b\n\n1. one\n2. two\n* c");
    expect(blocks.map((b) => b.type)).toEqual(["ul", "ol", "ul"]);
    expect((blocks[0] as { items: unknown[] }).items).toHaveLength(2);
    expect((blocks[1] as { items: unknown[] }).items).toHaveLength(2);
    expect((blocks[2] as { items: unknown[] }).items).toHaveLength(1);
  });

  it("parses fenced code blocks literally (markdown inside is inert)", () => {
    const blocks = parseMarkdown("before\n\n```\n**not bold** # not a heading\n```\n\nafter");
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "code", "paragraph"]);
    expect((blocks[1] as { code: string }).code).toBe("**not bold** # not a heading");
  });

  it("treats an unclosed fence as a code block to EOF", () => {
    const blocks = parseMarkdown("```\nstill code");
    expect(blocks).toEqual([{ type: "code", code: "still code" }]);
  });

  it("parses blockquotes (multi-line) and rules", () => {
    const blocks = parseMarkdown("> quoted one\n> quoted two\n\n---\n\nend");
    expect(blocks.map((b) => b.type)).toEqual(["quote", "hr", "paragraph"]);
  });

  it("returns no blocks for empty/blank input", () => {
    expect(parseMarkdown("")).toEqual([]);
    expect(parseMarkdown("\n\n  \n")).toEqual([]);
  });
});
