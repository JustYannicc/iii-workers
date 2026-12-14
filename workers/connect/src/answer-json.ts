// JSON as connect reads a service's answer. Connect withholds fields, judges refusals and keeps
// captured secrets by their field's name, so whatever JSON.parse takes is read as JSON, and an
// answer connect cannot read with certainty is refused instead of passed on.
import { Context, Option, Schema } from "effect";
import { keysGuarded } from "iii-effect";

/** A JSON value, as JSON.parse makes one with its numbers finite. */
type Json = typeof Schema.Json.Type;
const isJson = Schema.is(Schema.Json);
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const isList = Schema.is(Schema.Array(Schema.Unknown));
/** The numbers JSON.parse can make that JSON cannot write: it has no literal for NaN. */
const NON_FINITE: ReadonlySet<unknown> = new Set([
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
]);

const BACKSLASH = "\\";

/** The deepest nesting connect reads; an answer nested deeper is refused, never walked. */
export const MOST_ANSWER_DEPTH = 512;

/**
 * Whether this runtime reads JSON field names as they are written: iii-effect's own check, the
 * one every worker's payloads are held to, so connect and the workers agree on what this runtime
 * is. The SDK's guard sees function results, not an answer handed back as base64 bytes, so connect
 * refuses here too.
 */
export const namesReadAsWritten = (): boolean => !keysGuarded();

/** A byte order mark some services put before their JSON, which JSON.parse refuses. */
const BOM = "\u{FEFF}";

/** What a walk of a parsed answer found. */
interface Walked {
  readonly tooDeep: boolean;
  readonly backslashInNames: boolean;
  readonly nonFinite: boolean;
}

/**
 * Walks a parsed answer without recursion, so no answer can exhaust the stack: whether it nests
 * deeper than MOST_ANSWER_DEPTH (where it stops), whether any object has a field name holding a
 * backslash, and whether any number is not finite (1e400 parses as Infinity).
 */
/** A value of the answer still to look at, and how deep it sits. */
interface Pending {
  readonly value: unknown;
  readonly depth: number;
}

const walk = (root: Pending): Walked => {
  const pending: Pending[] = [root];
  let backslashInNames = false;
  let nonFinite = false;
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { depth } = next;
    if (depth > MOST_ANSWER_DEPTH) {
      return { backslashInNames, nonFinite, tooDeep: true };
    }
    if (isList(next.value)) {
      for (const item of next.value) {
        pending.push({ depth: depth + 1, value: item });
      }
    } else if (isObject(next.value)) {
      for (const [name, item] of Object.entries(next.value)) {
        backslashInNames ||= name.includes(BACKSLASH);
        pending.push({ depth: depth + 1, value: item });
      }
    } else if (NON_FINITE.has(next.value)) {
      nonFinite = true;
    }
  }
  return { backslashInNames, nonFinite, tooDeep: false };
};

/** A number JSON cannot write (Infinity, -Infinity) as the null JSON.stringify writes for it. */
const finite = <Value>(_name: string, value: Value): Value | null =>
  NON_FINITE.has(value) ? null : value;

/**
 * An answer read as JSON, or why it was not: not JSON at all (JSON.parse refused it), or JSON
 * connect cannot read with certainty (nested too deep, or field names this runtime may misread).
 */
export type AnswerJson =
  | { readonly json: Json }
  | { readonly unread: "not_json" | "untrusted" };

/**
 * A service's answer as JSON: whatever JSON.parse takes is JSON, read by name for withholding,
 * refusals and captures. A number too large for a double (1e400, -1e400) becomes null before
 * anything reads it, as JSON.stringify would write it on the way out, so the answer is withheld,
 * judged and captured like any other and passed on as JSON. An answer nested deeper than
 * MOST_ANSWER_DEPTH is refused. Where this runtime does not read field names as written, an
 * answer with a field name holding a backslash is refused: such a name cannot be trusted to be
 * the one the service wrote. `trusted` is the runtime's own check, given only by tests.
 */
export const readAnswerJson = (
  text: string,
  trusted: boolean = namesReadAsWritten()
): AnswerJson => {
  // JSON after a byte order mark is still JSON: read without it, so it is withheld like any other.
  const json = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { unread: "not_json" };
  }
  const first = walk({ depth: 0, value: parsed });
  if (first.tooDeep) {
    return { unread: "untrusted" };
  }
  // Read again with each non-finite number as null; its depth is known to be bounded now.
  const read: unknown = first.nonFinite ? JSON.parse(json, finite) : parsed;
  const found = first.nonFinite ? walk({ depth: 0, value: read }) : first;
  if (found.tooDeep || (!trusted && found.backslashInNames) || !isJson(read)) {
    return { unread: "untrusted" };
  }
  return { json: read };
};

/**
 * Whether connect trusts the field names this runtime reads. Unset, the runtime's own check is
 * asked at each read, so a check iii-effect turns on later reaches connect too; a test provides
 * an answer to prove either path wherever it runs.
 */
export const AnswerNamesTrusted = Context.Reference<Option.Option<boolean>>(
  "connect/AnswerNamesTrusted",
  { defaultValue: Option.none }
);
