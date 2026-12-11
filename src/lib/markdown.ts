/**
 * Markdown parsing for the task context pane description preview (E28.1).
 *
 * A deliberately small, deterministic, line-based parser for the subset of
 * markdown that fits 2000-character task descriptions (headings, bold,
 * italic, inline + fenced code, lists, blockquotes, rules, links). The
 * parser produces an AST of plain data - the component renders it as React
 * nodes, so user text is always React-escaped (no innerHTML anywhere) and
 * the only untrusted output (link hrefs) passes the protocol allowlist in
 * `safeHref`. Hand-rolled on purpose (ADR-6: no new runtime dependencies).
 *
 * Plain-text parity: a description with no markdown syntax parses to plain
 * paragraphs - the same structure `DescriptionText` emits (blank line
 * breaks paragraphs; single newlines stay line breaks) - so non-markdown
 * descriptions render byte-identically to before E28.1.
 */

export type InlineNode =
  | { type: "text"; text: string }
  | { type: "bold"; children: InlineNode[] }
  | { type: "italic"; children: InlineNode[] }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string };

export type BlockNode =
  | { type: "heading"; level: 1 | 2 | 3; children: InlineNode[] }
  | { type: "paragraph"; lines: InlineNode[][] }
  | { type: "code"; code: string }
  | { type: "ul"; items: InlineNode[][] }
  | { type: "ol"; items: InlineNode[][] }
  | { type: "quote"; children: InlineNode[] }
  | { type: "hr" };

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/**
 * Link-URL sanitization: only http(s), mailto, and same-origin relative
 * URLs survive; everything else (javascript:, data:, vbscript:, …) is
 * rejected so the renderer shows the link text as plain text instead.
 */
export function safeHref(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  if (/^mailto:/i.test(url)) return url;
  if (/^\/(?!\/)/.test(url)) return url; // same-origin absolute path
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return null; // any other scheme (javascript:, data:, …)
  return url; // schemeless relative path
}

// ---------------------------------------------------------------------------
// Inline parsing
// ---------------------------------------------------------------------------

/** Parse inline markdown (emphasis, code spans, links, escapes). */
export function parseInline(input: string): InlineNode[] {
  // Code spans are extracted first so their contents are never parsed.
  const parts = input.split(/(`[^`\n]+`)/g);
  const nodes: InlineNode[] = [];
  for (const part of parts) {
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`") && !part.includes("\n")) {
      nodes.push({ type: "code", text: part.slice(1, -1) });
    } else if (part) {
      nodes.push(...parseEmphasis(part));
    }
  }
  return mergeText(nodes);
}

function isSpace(c: string | undefined): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r";
}

function parseEmphasis(s: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let buf = "";
  const flush = () => {
    if (buf) {
      nodes.push({ type: "text", text: buf });
      buf = "";
    }
  };
  let i = 0;
  while (i < s.length) {
    // Escape: \x -> literal x.
    if (s[i] === "\\" && i + 1 < s.length) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    // Link: [text](url). The URL is extracted with balanced parens so a
    // URL like javascript:alert(1) is captured whole (and then rejected by
    // safeHref) instead of truncating at the first ")".
    if (s[i] === "[") {
      const closeBracket = s.indexOf("]", i + 1);
      if (closeBracket > i + 1 && s[closeBracket + 1] === "(") {
        const openParen = closeBracket + 1;
        let depth = 1;
        let closeParen = -1;
        for (let j = openParen + 1; j < s.length; j++) {
          if (s[j] === "(") depth += 1;
          else if (s[j] === ")") {
            depth -= 1;
            if (depth === 0) {
              closeParen = j;
              break;
            }
          }
        }
        if (closeParen > openParen + 1) {
          const text = s.slice(i + 1, closeBracket);
          const href = s.slice(openParen + 1, closeParen);
          const safe = safeHref(href);
          flush();
          if (safe !== null && text) {
            nodes.push({ type: "link", text, href: safe });
          } else {
            // Unsafe or empty: render the link text as plain text (no href).
            nodes.push({ type: "text", text: text });
          }
          i = closeParen + 1;
          continue;
        }
      }
    }
    // Bold: **…**, with markdown flanking guards (opening ** must be
    // followed by a non-space; the closing ** preceded by a non-space).
    if (s.startsWith("**", i) && !isSpace(s[i + 2])) {
      let close = -1;
      for (let j = i + 2; j < s.length; j++) {
        if (s.startsWith("**", j) && !isSpace(s[j - 1]) && s[j + 2] !== "*" && j > i + 2) {
          close = j;
          break;
        }
      }
      if (close > -1) {
        flush();
        nodes.push({ type: "bold", children: parseEmphasis(s.slice(i + 2, close)) });
        i = close + 2;
        continue;
      }
    }
    // Italic: *…* (a single star; the bold case above wins on **). Same
    // flanking guards so "2 * 3" does not become emphasis.
    if (s[i] === "*" && s[i + 1] !== "*" && !isSpace(s[i + 1])) {
      let close = -1;
      for (let j = i + 1; j < s.length; j++) {
        if (s[j] === "*" && s[j + 1] !== "*" && !isSpace(s[j - 1]) && j > i + 1) {
          close = j;
          break;
        }
      }
      if (close > -1) {
        flush();
        nodes.push({ type: "italic", children: parseEmphasis(s.slice(i + 1, close)) });
        i = close + 1;
        continue;
      }
    }
    buf += s[i];
    i += 1;
  }
  flush();
  return nodes;
}

function mergeText(nodes: InlineNode[]): InlineNode[] {
  const out: InlineNode[] = [];
  for (const node of nodes) {
    const prev = out[out.length - 1];
    if (node.type === "text" && prev && prev.type === "text") {
      prev.text += node.text;
    } else {
      out.push(node);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Block parsing
// ---------------------------------------------------------------------------

const HEADING_RE = /^(#{1,3})\s+(.*)$/;
const HR_RE = /^ {0,3}(-{3,}|\*{3,}|_{3,})\s*$/;
const UL_RE = /^[ \t]*[-*+]\s+(.*)$/;
const OL_RE = /^[ \t]*\d+[.)]\s+(.*)$/;
const QUOTE_RE = /^ {0,3}>\s?(.*)$/;
const FENCE_RE = /^(```|~~~)\s*\S*\s*$/;

/** Parse a markdown document into block nodes. */
export function parseMarkdown(source: string): BlockNode[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: BlockNode[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let quote: string[] | null = null;

  const flushParagraph = () => {
    if (paragraph.length) {
      blocks.push({ type: "paragraph", lines: paragraph.map(parseInline) });
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      blocks.push(
        list.ordered
          ? { type: "ol", items: list.items.map(parseInline) }
          : { type: "ul", items: list.items.map(parseInline) },
      );
      list = null;
    }
  };
  const flushQuote = () => {
    if (quote) {
      blocks.push({ type: "quote", children: parseInline(quote.join("\n")) });
      quote = null;
    }
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block: ``` (language ignored) … closing fence or EOF.
    if (FENCE_RE.test(line)) {
      flushAll();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume the closing fence
      blocks.push({ type: "code", code: code.join("\n") });
      continue;
    }

    if (line.trim() === "") {
      flushAll();
      i += 1;
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      flushAll();
      blocks.push({ type: "heading", level: heading[1].length as 1 | 2 | 3, children: parseInline(heading[2]) });
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      flushAll();
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    const ul = line.match(UL_RE);
    if (ul && !HR_RE.test(line)) {
      flushParagraph();
      flushQuote();
      if (list && !list.ordered) list.items.push(ul[1]);
      else {
        flushList();
        list = { ordered: false, items: [ul[1]] };
      }
      i += 1;
      continue;
    }

    const ol = line.match(OL_RE);
    if (ol) {
      flushParagraph();
      flushQuote();
      if (list && list.ordered) list.items.push(ol[1]);
      else {
        flushList();
        list = { ordered: true, items: [ol[1]] };
      }
      i += 1;
      continue;
    }

    const quoteMatch = line.match(QUOTE_RE);
    if (quoteMatch) {
      flushParagraph();
      flushList();
      if (quote) quote.push(quoteMatch[1]);
      else quote = [quoteMatch[1]];
      i += 1;
      continue;
    }

    // Plain line: accumulates into the current paragraph.
    flushList();
    flushQuote();
    paragraph.push(line);
    i += 1;
  }
  flushAll();
  return blocks;
}
