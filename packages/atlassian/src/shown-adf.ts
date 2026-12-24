// A formatted text as the person asked about it reads it: all it says, where its links lead, and
// who is mentioned by their name at Atlassian. What a text may hold is listed here, by Atlassian's
// description of the format (https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/).
// How it looks (bold, a heading's level, a cell's colour) is taken and not said; anything else, such
// as a picture, a task's tick or an app's block, is not shown, so the call is refused instead.
import { Predicate } from "effect";
import type { Schema } from "effect";

import { dayOf, fromAdf } from "./adf.ts";
import { textAt } from "./given.ts";

/** The nodes a text may have, each with the attributes it may have. */
const NODES: ReadonlyMap<string, readonly string[]> = new Map([
  ["blockCard", ["url"]],
  ["blockquote", []],
  ["bulletList", []],
  ["codeBlock", ["language"]],
  ["date", ["timestamp"]],
  ["doc", []],
  ["embedCard", ["layout", "url", "width"]],
  ["emoji", ["id", "shortName", "text"]],
  ["hardBreak", []],
  ["heading", ["level"]],
  ["inlineCard", ["url"]],
  ["listItem", []],
  ["mention", ["accessLevel", "id", "text"]],
  ["orderedList", ["order"]],
  ["panel", ["panelType"]],
  ["paragraph", []],
  ["rule", []],
  ["status", ["color", "style", "text"]],
  ["table", ["displayMode", "isNumberColumnEnabled", "layout", "width"]],
  ["tableCell", ["background", "colspan", "colwidth", "rowspan"]],
  ["tableHeader", ["background", "colspan", "colwidth", "rowspan"]],
  ["tableRow", []],
  ["text", []],
]);

/** The marks a node may carry, each with its attributes. */
const MARKS: ReadonlyMap<string, readonly string[]> = new Map([
  ["alignment", ["align"]],
  ["backgroundColor", ["color"]],
  ["code", []],
  ["em", []],
  ["indentation", ["level"]],
  ["link", ["href"]],
  ["strike", []],
  ["strong", []],
  ["subsup", ["type"]],
  ["textColor", ["color"]],
  ["underline", []],
]);

const NODE_KEYS = ["attrs", "content", "marks", "text", "type", "version"];
const MARK_KEYS = ["attrs", "type"];
/** An editor's own number for a node, which says nothing. */
const LOCAL_ID = "localId";
/** The most nesting shown; a document deeper than this is not shown. */
const DEEPEST = 60;

const isRecord = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** The attributes the line shows, wherever they stand; every other one is only how a text looks. */
const SAID = new Set(["href", "id", "shortName", "text", "timestamp", "url"]);
/** How a look is written: a colour, a language, a number for the editor. Never words. */
const LOOK = /^[\w#+.-]{0,64}$/u;

/** Whether an attribute is what the line shows of it, or so little that it can go unsaid. */
const isOfItsKind = ([name, value]: readonly [
  string,
  Schema.Json,
]): boolean => {
  if (SAID.has(name)) {
    return (
      value === null ||
      Predicate.isString(value) ||
      (name === "timestamp" && Predicate.isNumber(value))
    );
  }
  if (name === "colwidth" && Array.isArray(value)) {
    return value.every((width) => Predicate.isNumber(width));
  }
  return Predicate.isString(value)
    ? LOOK.test(value)
    : value === null || Predicate.isNumber(value) || Predicate.isBoolean(value);
};

/** Whether a node or a mark holds only what `kinds` lists for its type, each of its kind. */
const isKnown = (
  thing: Schema.JsonObject,
  kinds: ReadonlyMap<string, readonly string[]>,
  keys: readonly string[]
): boolean => {
  const { attrs = {}, type } = thing;
  const known = Predicate.isString(type) ? kinds.get(type) : undefined;
  return (
    known !== undefined &&
    isRecord(attrs) &&
    Object.keys(thing).every((key) => keys.includes(key)) &&
    Object.keys(attrs).every(
      (key) => key === LOCAL_ID || known.includes(key)
    ) &&
    Object.entries(attrs).every(isOfItsKind)
  );
};

/** The characters of `text` as an emoji's id writes them: `1f44d`. */
const idOf = (text: string) =>
  Array.from(text, (each) => each.codePointAt(0)?.toString(16)).join("-");

type Leaf = (
  node: Schema.JsonObject,
  person: (id: string) => string
) => Schema.JsonObject | undefined;

/**
 * An emoji by its name, then what else the call says of it: `text` stands in for one Atlassian
 * does not know and can be any words, and an `id` can be another emoji's.
 */
const emoji: Leaf = ({ attrs }) => {
  const name = textAt(attrs, "shortName");
  const text = textAt(attrs, "text");
  const id = textAt(attrs, "id");
  return name === undefined || name === ""
    ? undefined
    : {
        text: [
          name,
          text === name ? undefined : text,
          id === idOf(text ?? "") ? undefined : id,
        ]
          .filter((part) => part !== undefined)
          .join(" "),
        type: "text",
      };
};

/** Where a text's links lead; undefined for a mark that is not known, or a link to nowhere. */
const linksOf = (
  marks: Schema.Json | undefined
): readonly string[] | undefined => {
  const each: readonly Schema.Json[] = Array.isArray(marks) ? marks : [];
  const known = each.flatMap((mark) =>
    isRecord(mark) &&
    isKnown(mark, MARKS, MARK_KEYS) &&
    (mark.type !== "link" || textAt(mark, "attrs", "href") !== undefined)
      ? [mark]
      : []
  );
  const links = known.flatMap(({ attrs, type }) =>
    type === "link" && isRecord(attrs) && Predicate.isString(attrs.href)
      ? [attrs.href]
      : []
  );
  return known.length === each.length ? links : undefined;
};

/** A mention by the person's name; undefined when the text calls them otherwise. */
const mention: Leaf = ({ attrs }, person) => {
  const id = textAt(attrs, "id");
  const text = textAt(attrs, "text");
  const called = id === undefined ? undefined : `@${person(id)}`;
  return called !== undefined && (text === undefined || text === called)
    ? { text: called, type: "text" }
    : undefined;
};

const card: Leaf = (node) =>
  textAt(node, "attrs", "url") === undefined ? undefined : node;

/** The nodes that stand for themselves, by what shows them; one with anything inside is not shown. */
const LEAVES: ReadonlyMap<string, Leaf> = new Map([
  ["blockCard", card],
  [
    "date",
    (node) =>
      dayOf(textAt(node, "attrs", "timestamp")) === "" ? undefined : node,
  ],
  ["embedCard", card],
  ["emoji", emoji],
  ["hardBreak", (node) => node],
  ["inlineCard", card],
  ["mention", mention],
  ["rule", (node) => node],
  [
    "status",
    (node) => (textAt(node, "attrs", "text") === undefined ? undefined : node),
  ],
]);

/** The document with every link and name written out; undefined for one words cannot show. */
const spelled = (
  node: Schema.Json,
  person: (id: string) => string,
  depth = 0
): Schema.JsonObject | undefined => {
  if (depth > DEEPEST || !isRecord(node) || !isKnown(node, NODES, NODE_KEYS)) {
    return undefined;
  }
  const { content, text, type, version } = node;
  const links = linksOf(node.marks);
  if (links === undefined || version !== (type === "doc" ? 1 : undefined)) {
    return undefined;
  }
  if (type === "text" && Predicate.isString(text) && content === undefined) {
    const words = [text, ...links.map((link) => `(${link})`)].join(" ");
    return { text: words, type };
  }
  if (type === "text" || text !== undefined || links.length > 0) {
    return undefined;
  }
  const leaf = LEAVES.get(textAt(node, "type") ?? "");
  if (leaf !== undefined) {
    return content === undefined ? leaf(node, person) : undefined;
  }
  if (content === undefined) {
    return node;
  }
  const inside = Array.isArray(content)
    ? content.map((child: Schema.Json) => spelled(child, person, depth + 1))
    : [undefined];
  const shown = inside.filter((child) => child !== undefined);
  return shown.length === inside.length
    ? Object.fromEntries([...Object.entries(node), ["content", shown]])
    : undefined;
};

/** What `document` says, in words; undefined when words cannot show all of it. */
export const shownText = (
  document: Schema.Json,
  person: (id: string) => string
): string | undefined => {
  if (Predicate.isString(document)) {
    return document;
  }
  const words = spelled(document, person);
  return words === undefined ? undefined : (fromAdf(words) ?? undefined);
};
