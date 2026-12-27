// Whether a text keeps all it holds when it is changed as plain words, which is all a page can write so
// far. Asked of what the change itself is held to (keep.ts), and what it would lose is the reason why it
// is not offered. Pure.
import { fromAdf, keptSaid, listAt, partedIn, textAt } from "atlassian";
import { Equal, Predicate, Schema } from "effect";

import { MOST_CHARACTERS } from "../contracts/shared.ts";
import { goneWith } from "../keep.ts";
import type { Which } from "../keep.ts";
import { mentionedIn, textToAdf } from "../rich-text.ts";

const asJson = Schema.decodeUnknownSync(Schema.Json);

/** The words to start from, or why the text is not one to change here. */
export type Plain = { readonly text: string } | { readonly why: string };

const CHANGE_THERE = "Change it in Jira.";
/** The words of what stands in a paragraph, blanks at its beginning too, which no line would show. */
const wordsOf = (node: Schema.Json) => {
  const type = textAt(node, "type");
  if (type === "text") {
    return textAt(node, "text") ?? "";
  }
  return type === "hardBreak" ? "\n" : (fromAdf(node) ?? "");
};
/**
 * The paragraphs of a text. Left out is what nobody misses, and what most texts have somewhere: blanks at the
 * end of a line, and empty lines at the end of all of it.
 */
const paragraphsIn = (document: Schema.Json) => {
  const all = listAt(document, "content").map((paragraph) =>
    listAt(paragraph, "content")
      .map(wordsOf)
      .join("")
      .replaceAll(/[ \t]+$/gmu, "")
  );
  while (all.at(-1)?.trim() === "") {
    all.pop();
  }
  return all.map((words, index) =>
    index === all.length - 1 ? words.trimEnd() : words
  );
};
/** Whether both have the same words in the same paragraphs. A text from before documents has none to lose. */
const hasSameLines = (there: Schema.Json, written: Schema.Json) =>
  Predicate.isString(there) ||
  Equal.equals(paragraphsIn(there), paragraphsIn(written));

const listed = (all: readonly string[]) =>
  all.length < 2
    ? all.join("")
    : `${all.slice(0, -1).join(", ")} and ${all.at(-1) ?? ""}`;

export const plainOf = (what: Which, there: Schema.Json): Plain => {
  const text = fromAdf(there) ?? "";
  const written = asJson(textToAdf(text));
  const lost = [
    ...keptSaid(partedIn(there).kept),
    ...goneWith(what, there, written).map((said) =>
      said.slice(`${what}: `.length)
    ),
  ];
  if (lost.length > 0) {
    return {
      why: `It has ${listed([...new Set(lost)])}, which would be lost when it is changed as plain text. ${CHANGE_THERE}`,
    };
  }
  if (text.length > MOST_CHARACTERS) {
    return {
      why: `It is longer than what can be changed here. ${CHANGE_THERE}`,
    };
  }
  // A mention that somebody only wrote about would become one.
  if (mentionedIn(text).length > 0) {
    return {
      why: `It would not come back as it is when it is changed as plain text. ${CHANGE_THERE}`,
    };
  }
  if (!hasSameLines(there, written)) {
    return {
      why: `It has empty lines, or blanks at its beginning, which would be lost when it is changed as plain text. ${CHANGE_THERE}`,
    };
  }
  return { text };
};
