// JSON as connect reads a service's answer. Connect withholds fields, judges refusals and keeps
// captured secrets by their field's name, so it reads an answer only where it can trust those
// names, and refuses one it cannot instead of passing it on.
import { Context, Schema } from "effect";
import { keysGuarded } from "iii-effect";

/** A JSON value, as JSON.parse makes one. */
type Json = typeof Schema.Json.Type;
const isJson = Schema.is(Schema.Json);
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));

const BACKSLASH = "\\";

/**
 * Whether this runtime reads JSON field names as they are written: iii-effect's own check, the
 * one every worker's payloads are held to, so connect and the workers agree on what this runtime
 * is. The SDK's guard sees function results, not an answer handed back as base64 bytes, so connect
 * refuses here too.
 */
export const namesReadAsWritten = !keysGuarded;

/** Whether any object in a parsed value has a field name holding a backslash, at any depth. */
const backslashInNames = (value: Json): boolean => {
  if (isList(value)) {
    return value.some(backslashInNames);
  }
  if (isObject(value)) {
    return Object.entries(value).some(
      ([name, inner]) => name.includes(BACKSLASH) || backslashInNames(inner)
    );
  }
  return false;
};

/** An answer read as JSON, or why it was not: not JSON, or names connect cannot trust. */
export type AnswerJson =
  | { readonly json: Json }
  | { readonly unread: "not_json" | "untrusted_names" };

/**
 * A service's answer as JSON. Where this runtime does not read field names as written, an answer
 * with a field name holding a backslash is not taken: such a name cannot be trusted to be the one
 * the service wrote. `trusted` is the runtime's own check, given only by tests.
 */
export const readAnswerJson = (
  text: string,
  trusted: boolean = namesReadAsWritten
): AnswerJson => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { unread: "not_json" };
  }
  if (!isJson(parsed)) {
    return { unread: "not_json" };
  }
  const json = parsed;
  return !trusted && backslashInNames(json)
    ? { unread: "untrusted_names" }
    : { json };
};

/**
 * Whether connect trusts the field names this runtime reads: the runtime's own check, unless a
 * test provides another answer to prove the refusing path wherever it runs.
 */
export const AnswerNamesTrusted = Context.Reference<boolean>(
  "connect/AnswerNamesTrusted",
  { defaultValue: () => namesReadAsWritten }
);
