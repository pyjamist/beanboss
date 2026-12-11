/**
 * Body prose rendering (E19.2, 2026-12-01). The reference scheme (16px base,
 * ~1.6 leading, 16px paragraph margins, high-contrast ink) mapped onto this
 * app's 12px-based scale: 13px / 1.6 / 12px paragraph gaps / tx1 ink.
 * Blank lines become paragraph breaks; single newlines stay as line breaks.
 * The reference face (proxima-nova) is licensed and cannot be self-hosted -
 * Inter stays (ADR-4) and the proportions are adopted instead.
 */
export function DescriptionText({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  const paragraphs = text.split(/\n{2,}/);
  return (
    <div className={`text-[13px] leading-[1.6] text-tx1 ${className}`}>
      {paragraphs.map((paragraph, index) => (
        <p
          key={index}
          className={`whitespace-pre-line${index < paragraphs.length - 1 ? " mb-3" : ""}`}
        >
          {paragraph}
        </p>
      ))}
    </div>
  );
}
