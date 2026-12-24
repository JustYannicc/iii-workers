// A formatted text somebody edits can hold what no line can show, such as a picture. It stays, whole
// and in its order, though the words around it can change: here such a text is taken apart, and what
// stays is said by kind and number.
import { Predicate } from "effect";
import type { Schema } from "effect";

import { GAP } from "./adf.ts";
import { listAt, textAt } from "./given.ts";
import { isShowable } from "./shown-adf.ts";

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);
const isList = (value: Schema.Json | undefined): value is Schema.JsonArray =>
  Array.isArray(value);

/** The nodes that hold words; in any other one a part has a line of its own. */
const WORDS = new Set(["codeBlock", "heading", "paragraph"]);
const SIGN = { text: GAP, type: "text" };

/**
 * A document apart: the parts no line can show, whole and in their order; `rest`, it without them;
 * and `shown`, it with a sign where each of them stands, so that a line never joins the words before
 * and after one as if nothing were between them.
 */
export const partedIn = (document: Schema.Json) => {
  const kept: Schema.Json[] = [];
  const apart = (
    node: Schema.JsonObject,
    instead: readonly Schema.Json[],
    parts: Schema.Json[]
  ): Schema.JsonObject => {
    if (!isList(node.content)) {
      return node;
    }
    const content = node.content.flatMap((child) => {
      if (isRecord(child) && isShowable(child)) {
        return [apart(child, instead, parts)];
      }
      parts.push(child);
      return WORDS.has(textAt(node, "type") ?? "")
        ? instead
        : instead.map((sign) => ({ content: [sign], type: "paragraph" }));
    });
    return Object.fromEntries([...Object.entries(node), ["content", content]]);
  };
  if (!isRecord(document)) {
    return { kept, rest: document, shown: document };
  }
  // A document that is none of Atlassian's stays whole.
  return isShowable(document)
    ? {
        kept,
        rest: apart(document, [], kept),
        shown: apart(document, [SIGN], []),
      }
    : { kept: [document], rest: null, shown: GAP };
};

/** What one is called, and several. */
type Kind = readonly [one: string, several: string];
const FILE: Kind = ["picture or file", "pictures or files"];
const FOLD: Kind = ["expandable section", "expandable sections"];
const MACRO: Kind = ["macro", "macros"];
const TASKS: Kind = ["task list", "task lists"];
const OTHER: Kind = ["part only Jira can show", "parts only Jira can show"];
/** What a person calls such a part, one of it and several. */
const PARTS: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ["blockTaskItem", TASKS],
  ["bodiedExtension", MACRO],
  ["decisionList", ["decision list", "decision lists"]],
  ["expand", FOLD],
  ["extension", MACRO],
  ["inlineExtension", MACRO],
  ["media", FILE],
  ["mediaGroup", FILE],
  ["mediaInline", FILE],
  ["mediaSingle", FILE],
  ["mention", ["mention of a special kind", "mentions of a special kind"]],
  ["nestedExpand", FOLD],
  ["taskList", TASKS],
]);
/** How many a part stands for: a group of files is as many as it holds. */
const countOf = (part: Schema.Json) => {
  const files = listAt(part, "content").filter(
    (child) => textAt(child, "type") === "media"
  );
  return PARTS.get(textAt(part, "type") ?? "") === FILE
    ? Math.max(1, files.length)
    : 1;
};

/** The parts by kind and number, in the order they come: `2 pictures or files`, `1 macro`. */
export const keptSaid = (kept: readonly Schema.Json[]): readonly string[] => {
  const counts = new Map<Kind, number>();
  for (const part of kept) {
    const kind = PARTS.get(textAt(part, "type") ?? "") ?? OTHER;
    counts.set(kind, (counts.get(kind) ?? 0) + countOf(part));
  }
  return [...counts].map(
    ([[single, several], count]) => `${count} ${count === 1 ? single : several}`
  );
};
