// Where the rows of a model list stand in its text, so that one can be added to without rewriting it.
import { Schema } from "effect";

const decodeName = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.String)
);

/**
 * Where each object of the top-level `data` array ends (its closing brace). For JSON that has been
 * parsed already: strings are the only place a bracket means nothing.
 */
export const rowEnds = (text: string) => {
  const ends: number[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  let name = "";
  let inData = false;
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at];
    if (quoted) {
      if (ch === "\\") {
        at += 1;
      } else if (ch === '"') {
        quoted = false;
        if (depth === 1) {
          name = text.slice(start, at + 1);
        }
      }
    } else if (ch === '"') {
      quoted = true;
      start = at;
    } else if (ch === "{" || ch === "[") {
      depth += 1;
      if (depth === 2) {
        inData = ch === "[" && decodeName(name) === "data";
      }
    } else if (ch === "}" || ch === "]") {
      if (depth === 3 && inData) {
        ends.push(at);
      }
      depth -= 1;
    }
  }
  return ends;
};
