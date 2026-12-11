import { Fragment } from "react";

import { parseMarkdown, type BlockNode, type InlineNode } from "@/lib/markdown";

/**
 * Markdown preview rendering (E28.1) - the task context pane's description.
 *
 * Renders the `parseMarkdown` AST as React nodes (text is React-escaped, so
 * no innerHTML/XSS surface) on the E19.2 prose scale (13px / 1.6 / tx1 ink).
 * Plain paragraphs keep the `DescriptionText` DOM (p.whitespace-pre-line +
 * mb-3 gaps) - non-markdown descriptions look exactly as before, and the
 * e2e contract on that selector is preserved. Headings step through
 * h4–h6 so the pane's h2 title stays the top of the outline.
 */

const HEADING_TAGS = ["h4", "h5", "h6"] as const;
const HEADING_SIZES = ["text-[15px]", "text-[14px]", "text-[13px]"];

function Inline({ nodes }: { nodes: InlineNode[] }) {
  return (
    <>
      {nodes.map((node, index) => {
        switch (node.type) {
          case "text":
            return <Fragment key={index}>{node.text}</Fragment>;
          case "bold":
            return (
              <strong key={index} className="font-semibold text-tx1">
                <Inline nodes={node.children} />
              </strong>
            );
          case "italic":
            return (
              <em key={index} className="italic">
                <Inline nodes={node.children} />
              </em>
            );
          case "code":
            return (
              <code
                key={index}
                className="rounded bg-surface px-1 py-px font-mono text-[12px] text-tx1"
              >
                {node.text}
              </code>
            );
          case "link":
            return (
              <a
                key={index}
                href={node.href}
                target="_blank"
                rel="noreferrer"
                className="text-accent underline underline-offset-2 hover:opacity-80"
              >
                {node.text}
              </a>
            );
        }
      })}
    </>
  );
}

function Block({ block, last }: { block: BlockNode; last: boolean }) {
  switch (block.type) {
    case "paragraph":
      return (
        <p className={`whitespace-pre-line${last ? "" : " mb-3"}`}>
          {block.lines.map((line, index) => (
            <Fragment key={index}>
              {index > 0 ? <br /> : null}
              <Inline nodes={line} />
            </Fragment>
          ))}
        </p>
      );
    case "heading": {
      const Tag = HEADING_TAGS[block.level - 1];
      return (
        <Tag
          className={`${HEADING_SIZES[block.level - 1]} font-semibold text-tx1 mt-3 mb-1.5 first:mt-0`}
        >
          <Inline nodes={block.children} />
        </Tag>
      );
    }
    case "code":
      return (
        <pre className="my-2 overflow-x-auto whitespace-pre rounded-md bg-surface p-3 font-mono text-[12px] leading-[1.5] text-tx1">
          <code>{block.code}</code>
        </pre>
      );
    case "ul":
      return (
        <ul className={`my-2 list-disc space-y-1 pl-5 marker:text-tx4${last ? "" : " mb-1"}`}>
          {block.items.map((item, index) => (
            <li key={index}>
              <Inline nodes={item} />
            </li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol className={`my-2 list-decimal space-y-1 pl-5 marker:text-tx4${last ? "" : " mb-1"}`}>
          {block.items.map((item, index) => (
            <li key={index}>
              <Inline nodes={item} />
            </li>
          ))}
        </ol>
      );
    case "quote":
      return (
        <blockquote className="my-2 border-l-2 border-hairline-strong pl-3 text-tx2">
          <p className="whitespace-pre-line">
            <Inline nodes={block.children} />
          </p>
        </blockquote>
      );
    case "hr":
      return <hr className="my-3 border-t border-hairline" />;
  }
}

export function MarkdownText({ text, className = "" }: { text: string; className?: string }) {
  const blocks = parseMarkdown(text);
  return (
    <div className={`text-[13px] leading-[1.6] text-tx1 ${className}`}>
      {blocks.map((block, index) => (
        <Block key={index} block={block} last={index === blocks.length - 1} />
      ))}
    </div>
  );
}
