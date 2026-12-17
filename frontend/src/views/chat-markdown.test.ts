import { describe, expect, it } from "vitest";
import { parseChatInlines, parseChatMarkdown } from "./chat-markdown";

describe("parseChatInlines", () => {
  it("leaves plain text as one segment", () => {
    expect(parseChatInlines("Start Josh Allen this week")).toEqual([{ text: "Start Josh Allen this week" }]);
  });

  it("parses **bold** and keeps the surrounding text", () => {
    expect(parseChatInlines("**Strong start:** Allen, because of the matchup")).toEqual([
      { text: "Strong start:", bold: true },
      { text: " Allen, because of the matchup" },
    ]);
  });

  it("parses single asterisks as bold too (the app has no italics)", () => {
    expect(parseChatInlines("a *lean* start")).toEqual([
      { text: "a " },
      { text: "lean", bold: true },
      { text: " start" },
    ]);
  });

  it("parses inline code", () => {
    expect(parseChatInlines("the `week` window")).toEqual([
      { text: "the " },
      { text: "week", code: true },
      { text: " window" },
    ]);
  });

  it("leaves an unmatched asterisk literal", () => {
    expect(parseChatInlines("3 * 4 = 12")).toEqual([{ text: "3 * 4 = 12" }]);
  });
});

describe("parseChatMarkdown", () => {
  it("splits paragraphs on lines and blank lines", () => {
    expect(parseChatMarkdown("First line\n\nSecond line").map((block) => block.type)).toEqual(["paragraph", "paragraph"]);
  });

  it("groups consecutive bullets into one list", () => {
    const blocks = parseChatMarkdown("Why:\n- Allen is **hot**\n- The matchup is soft\n\nVerdict: start him");
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "list", "paragraph"]);
    const list = blocks[1];
    if (list?.type !== "list") throw new Error("expected a list block");
    expect(list.ordered).toBe(false);
    expect(list.items).toHaveLength(2);
    expect(list.items[0]).toEqual([{ text: "Allen is " }, { text: "hot", bold: true }]);
  });

  it("groups numbered lines into an ordered list", () => {
    const blocks = parseChatMarkdown("1. First\n2. Second");
    expect(blocks).toHaveLength(1);
    const list = blocks[0];
    if (list?.type !== "list") throw new Error("expected a list block");
    expect(list.ordered).toBe(true);
    expect(list.items).toHaveLength(2);
  });

  it("keeps a numbered list together across blank lines instead of renumbering", () => {
    const blocks = parseChatMarkdown("1. Josh Allen\n\n2. Jalen Hurts");
    expect(blocks).toHaveLength(1);
    const list = blocks[0];
    if (list?.type !== "list") throw new Error("expected a list block");
    expect(list.items).toHaveLength(2);
  });

  it("records the starting number when a list does not begin at 1", () => {
    const blocks = parseChatMarkdown("3. Allen\n4. Hurts");
    const list = blocks[0];
    if (list?.type !== "list") throw new Error("expected a list block");
    expect(list.start).toBe(3);
  });
});
