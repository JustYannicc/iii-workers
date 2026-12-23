// A formatted text as the person asked about it reads it: all it says, where its links lead, and
// who is mentioned by their name at Atlassian. What a text may hold is listed here, by Atlassian's
// description of the format (https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/).
// How it looks (bold, a heading's level, a cell's colour) is taken and not said; anything else, such
// as a picture, a task's tick or an app's block, is not shown, so the call is refused instead.
import { Predicate } from "effect";
import type { Schema } from "effect";

import { fromAdf } from "./adf.ts";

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
const CARDS = new Set(["blockCard", "embedCard", "inlineCard"]);

/** The most nesting shown; a document deeper than this is not shown. */
const DEEPEST = 60;

const isRecord = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** Whether a node or a mark holds only what `kinds` lists for its type. */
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
    Object.keys(attrs).every((key) => key === LOCAL_ID || known.includes(key))
  );
};

const isCard = (type: Schema.Json | undefined) =>
  Predicate.isString(type) && CARDS.has(type);

const hasUrl = (attrs: Schema.Json | undefined) =>
  isRecord(attrs) && Predicate.isString(attrs.url);

/** Where a text's links lead; undefined when it carries a mark that is not known. */
const linksOf = (
  marks: Schema.Json | undefined
): readonly string[] | undefined => {
  const each: readonly Schema.Json[] = Array.isArray(marks) ? marks : [];
  const known = each.flatMap((mark) =>
    isRecord(mark) && isKnown(mark, MARKS, MARK_KEYS) ? [mark] : []
  );
  const links = known.flatMap(({ attrs, type }) =>
    type === "link" && isRecord(attrs) && Predicate.isString(attrs.href)
      ? [attrs.href]
      : []
  );
  return known.length === each.length ? links : undefined;
};

/** A mention by the person's name; undefined when the text calls them otherwise. */
const mentioned = (
  { id, text }: Schema.JsonObject,
  person: (id: string) => string
) => {
  const called = Predicate.isString(id) ? `@${person(id)}` : undefined;
  return called !== undefined && (text === undefined || text === called)
    ? { text: called, type: "text" }
    : undefined;
};

/** The document with every link and name written out; undefined for one words cannot show. */
const spelled = (
  node: Schema.Json,
  person: (id: string) => string,
  depth = 0
): Schema.JsonObject | undefined => {
  if (depth > DEEPEST || !isRecord(node) || !isKnown(node, NODES, NODE_KEYS)) {
    return undefined;
  }
  const { attrs, content, text, type, version } = node;
  const links = linksOf(node.marks);
  if (links === undefined || version !== (type === "doc" ? 1 : undefined)) {
    return undefined;
  }
  if (type === "text" && Predicate.isString(text)) {
    const words = [text, ...links.map((link) => `(${link})`)].join(" ");
    return { text: words, type };
  }
  if (type === "text" || text !== undefined || links.length > 0) {
    return undefined;
  }
  if (type === "mention") {
    return isRecord(attrs) ? mentioned(attrs, person) : undefined;
  }
  if (isCard(type)) {
    return hasUrl(attrs) ? node : undefined;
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
