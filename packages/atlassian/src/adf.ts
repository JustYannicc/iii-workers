// Atlassian Document Format, the JSON Jira keeps descriptions and comments in, to and from plain
// text. Writing: blank lines part paragraphs, single line breaks stay line breaks. Reading: the
// text of every node, with paragraphs, list items, headings and code on lines of their own;
// mentions, emoji, dates, cards and status lozenges by what they show. Formatting is not kept.
import { Predicate } from "effect";

/** One ADF node, as far as reading text needs it. */
interface Node {
  readonly type?: unknown;
  readonly text?: unknown;
  readonly attrs?: unknown;
  readonly content?: unknown;
}

/** An ADF document holding `text`. */
export const toAdf = (text: string) => ({
  content: text
    .replaceAll("\r\n", "\n")
    .split(/\n{2,}/u)
    .filter((paragraph) => paragraph.trim() !== "")
    .map((paragraph) => ({
      content: paragraph
        .split("\n")
        .flatMap((line, index) => [
          ...(index === 0 ? [] : [{ type: "hardBreak" }]),
          ...(line === "" ? [] : [{ text: line, type: "text" }]),
        ]),
      type: "paragraph",
    })),
  type: "doc",
  version: 1,
});

// Nodes whose text stands on lines of its own.
const BLOCKS = new Set([
  "blockquote",
  "codeBlock",
  "heading",
  "mediaSingle",
  "panel",
  "paragraph",
  "tableRow",
]);

const attr = (node: Node, name: string): string | undefined => {
  const value = Predicate.hasProperty(node.attrs, name)
    ? node.attrs[name]
    : undefined;
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : undefined;
};

const childrenOf = (node: Node): readonly Node[] =>
  Array.isArray(node.content)
    ? node.content.filter(
        (child): child is Node => typeof child === "object" && child !== null
      )
    : [];

const MILLISECONDS = /^-?\d+$/u;
/** A year of four digits; `toISOString` writes any other with a sign, and longer. */
const DAY = /^\d{4}-\d{2}-\d{2}(?=T)/u;

/** The day a date node stands for; empty when its timestamp is none. */
export const dayOf = (timestamp: string | undefined): string => {
  const at = new Date(
    MILLISECONDS.test(timestamp ?? "") ? Number(timestamp) : Number.NaN
  );
  return Number.isNaN(at.getTime())
    ? ""
    : (DAY.exec(at.toISOString())?.[0] ?? "");
};

// Nodes that are text of their own, by what they show.
const LEAVES: Readonly<Record<string, (node: Node) => string>> = {
  blockCard: (node) => attr(node, "url") ?? "",
  date: (node) => dayOf(attr(node, "timestamp")),
  embedCard: (node) => attr(node, "url") ?? "",
  emoji: (node) => attr(node, "text") ?? attr(node, "shortName") ?? "",
  hardBreak: () => "\n",
  inlineCard: (node) => attr(node, "url") ?? "",
  mention: (node) => attr(node, "text") ?? "@someone",
  rule: () => "\n---\n",
  status: (node) => `[${attr(node, "text") ?? ""}]`,
  text: (node) => (typeof node.text === "string" ? node.text : ""),
};

// What starts a list item or a table cell; their paragraphs stay on that line.
const ITEMS: Readonly<Record<string, string>> = {
  listItem: "\n- ",
  tableCell: " | ",
  tableHeader: " | ",
};

// The most nesting read; a document deeper than this is cut there.
const DEEPEST = 64;

const textOf = (
  node: Node,
  depth: number,
  out: string[],
  inItem = false
): void => {
  const type = typeof node.type === "string" ? node.type : "";
  const leaf = LEAVES[type];
  if (depth > DEEPEST || leaf !== undefined) {
    out.push(leaf === undefined ? "" : leaf(node));
    return;
  }
  const item = ITEMS[type];
  const block = BLOCKS.has(type) && !(inItem && type === "paragraph");
  out.push(item ?? (block ? "\n" : ""));
  for (const [index, child] of childrenOf(node).entries()) {
    // A second paragraph of an item starts its own line under the bullet.
    if (item !== undefined && index > 0 && child.type === "paragraph") {
      out.push("\n  ");
    }
    textOf(child, depth + 1, out, item !== undefined || (inItem && !block));
  }
  if (block) {
    out.push("\n");
  }
};

/** The text of an ADF document; null for a field that holds none. A string is taken as text. */
export const fromAdf = (document: unknown): string | null => {
  if (typeof document === "string") {
    return document;
  }
  if (typeof document !== "object" || document === null) {
    return null;
  }
  const out: string[] = [];
  textOf(document, 0, out);
  const text = out
    .join("")
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
  return text;
};
