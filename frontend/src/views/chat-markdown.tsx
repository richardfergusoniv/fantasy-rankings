/**
 * Minimal, safe markdown for chat answers: the model writes **bold**, `code`,
 * and lists, and rendering the raw text showed the asterisks. This parses just
 * those constructs into React elements (never HTML), so nothing in an answer
 * can inject markup. Single asterisks also map to bold: the app's design
 * language has no italics.
 */

export type ChatInline = { text: string; bold?: boolean; code?: boolean };

export type ChatBlock =
  | { type: "paragraph"; inlines: ChatInline[] }
  | { type: "list"; ordered: boolean; start?: number; items: ChatInline[][] };

const INLINE_PATTERN = /\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g;

export function parseChatInlines(text: string): ChatInline[] {
  const inlines: ChatInline[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_PATTERN)) {
    if (match.index > last) inlines.push({ text: text.slice(last, match.index) });
    if (match[3] !== undefined) inlines.push({ text: match[3], code: true });
    else inlines.push({ text: (match[1] ?? match[2])!, bold: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) inlines.push({ text: text.slice(last) });
  return inlines;
}

export function parseChatMarkdown(text: string): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  let list: { ordered: boolean; start?: number; items: ChatInline[][] } | null = null;
  const flushList = () => {
    if (list) blocks.push({ type: "list", ordered: list.ordered, start: list.start, items: list.items });
    list = null;
  };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    // A blank line does not end a list: answers often separate numbered
    // items with blank lines, and splitting there would renumber each item.
    if (!line) continue;
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      const ordered = bullet === null;
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, start: numbered ? Number(numbered[1]) : undefined, items: [] };
      }
      list.items.push(parseChatInlines(bullet ? bullet[1]! : numbered![2]!));
      continue;
    }
    flushList();
    blocks.push({ type: "paragraph", inlines: parseChatInlines(line) });
  }
  flushList();
  return blocks;
}

function renderInlines(inlines: ChatInline[]) {
  return inlines.map((inline, index) => (
    inline.bold
      ? <strong key={index}>{inline.text}</strong>
      : inline.code
        ? <code key={index}>{inline.text}</code>
        : <span key={index}>{inline.text}</span>
  ));
}

export function ChatMarkdown({ text }: { text: string }) {
  const blocks = parseChatMarkdown(text);
  return (
    <div className="chat-markdown">
      {blocks.map((block, index) => (
        block.type === "paragraph"
          ? <p key={index}>{renderInlines(block.inlines)}</p>
          : block.ordered
            ? <ol key={index} start={block.start !== undefined && block.start !== 1 ? block.start : undefined}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInlines(item)}</li>)}</ol>
            : <ul key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInlines(item)}</li>)}</ul>
      ))}
    </div>
  );
}
