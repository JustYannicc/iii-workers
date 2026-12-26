// Whether the decision page could show a call's values whole, for a worker that wants to know before it
// asks: a call with something hidden gets no Allow. It goes by the page's own verdict, and needs no Node.
import { Predicate, Schema } from "effect";

import { secretIn, shownOf } from "./decide/shown.ts";

// Only what kind of value it is: the schema of JSON would look through all of it again at every level.
const isList = (value: Schema.Json): value is readonly Schema.Json[] =>
  Array.isArray(value);
const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** The values as a call would carry them: one that JSON has no word for, such as NaN, changes there. */
const asSent = (values: Schema.Json) =>
  Schema.decodeUnknownSync(Schema.Json)(
    JSON.parse(JSON.stringify(values) ?? "null")
  );

/**
 * - "credential": it looks like a key or a password, or is given to the name of one.
 * - "fallback": a value for when there is none, as in `get("TOKEN", "…")`, beside a credential's name.
 * - "odd_words": beside a credential's name stands something that may be one, such as letters and
 *   digits mixed.
 * - "long_line": a line of more than 400 characters names a credential, and nobody can say what is its.
 * - "too_long": all of it together is too long, or nested too deep, to show.
 * - "number": a whole number too large to be shown as it would be sent.
 */
export type Why =
  | "credential"
  | "fallback"
  | "long_line"
  | "number"
  | "odd_words"
  | "too_long";

export interface Obstacle {
  /** The line it starts on, the first being 1, where it stands in a text. Never what stands there. */
  readonly line?: number;
  /**
   * The names and places that lead to the text, such as `["script"]`; empty for the value itself. The
   * names are the call's own.
   */
  readonly path?: readonly (number | string)[];
  readonly why: Why;
}

const NAMED = { known: "credential", value: "credential" } as const;

const inText = (
  text: string,
  path: readonly (number | string)[]
): Obstacle | undefined => {
  const found = secretIn(text);
  if (found === undefined) {
    return;
  }
  const { at, why } = found;
  return {
    line: text.slice(0, at).split("\n").length,
    path,
    why: why === "known" || why === "value" ? NAMED[why] : why,
  };
};

/** A text in the value that would be hidden, its names among them. */
const hiddenIn = (
  value: Schema.Json,
  path: readonly (number | string)[]
): Obstacle | undefined => {
  if (Predicate.isString(value)) {
    return inText(value, path);
  }
  let found: Obstacle | undefined;
  if (isList(value)) {
    for (const [index, item] of value.entries()) {
      found ??= hiddenIn(item, [...path, index]);
    }
  } else if (isRecord(value)) {
    for (const [name, item] of Object.entries(value)) {
      found ??= inText(name, path) ?? hiddenIn(item, [...path, name]);
    }
  }
  return found;
};

/**
 * Why the decision page would not offer Allow for a call with these values, or nothing when their
 * being readable stands in no way. The gate can still hide more before the page sees it: a value under
 * a name such as `password`.
 */
export const obstacleIn = (values: Schema.Json): Obstacle | undefined => {
  const sent = asSent(values);
  const { blocked } = shownOf({
    arguments: sent,
    function_call_id: "",
    function_id: "",
    held_by_gate: true,
    kind: "function",
    pending_at: 0,
    session_id: "",
  });
  if (blocked.includes("credential")) {
    // The page hides a text that a cut goes through where it can't tell, and only its length is in the way.
    return hiddenIn(sent, []) ?? { why: "too_long" };
  }
  if (blocked.includes("cut")) {
    return { why: "too_long" };
  }
  return blocked.includes("number") ? { why: "number" } : undefined;
};
