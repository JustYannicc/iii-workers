// A payload whose object key cannot be read reliably on this runtime is refused; see the
// self-test. It runs once, when this module loads, and its answer holds for the process: on a
// runtime that passes it nothing is refused and no payload is walked. It needs no Node, so a page
// in a browser uses it too.
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

const BACKSLASH = "\\";
const TAB = 9;
const SELF_TEST_KEY = "iii-effect-key-self-test";

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const readJson = (text: string) =>
  Schema.decodeUnknownOption(Schema.Json)(JSON.parse(text));

const selfTest = (): boolean => {
  readJson(`{"${SELF_TEST_KEY}":0,"\\\\":0}`);
  const read = readJson(`{"${SELF_TEST_KEY}":0,"\\t":0}`);
  const keys = Option.match(read, {
    onNone: () => [],
    onSome: (value) => (isObject(value) ? Object.keys(value) : []),
  });
  const [, second] = keys;
  return (
    keys.length === 2 && second?.length === 1 && second.codePointAt(0) === TAB
  );
};

let guarded = !selfTest();

/** Whether payloads are checked: this runtime failed the self-test, or `forceKeyGuard` ran. */
export const keysGuarded = (): boolean => guarded;

/**
 * Check payloads in this process even on a runtime that passes the self-test (a deployment that
 * wants the check regardless, a test of the refusal). It is never turned off again.
 */
export const forceKeyGuard = (): void => {
  guarded = true;
};

/** What a refusal says, after the function's id and what was refused. */
export const KEY_NOT_READABLE =
  "key not readable on this runtime: a payload whose object key cannot be read reliably on this runtime is refused (see iii-effect's key self-test)";

/**
 * Which keys the guard checks for a contract: every key (absent), only those its schemas read
 * (`"read"`), or none, its caller checking each item it keeps with `unreadableKeyIn` (`"caller"`).
 */
export type KeyGuard = "read" | "caller";

/** A JSON value, as the engine's client reads a payload. */
export type Json = typeof Schema.Json.Type;

/** A payload as JSON, read only while payloads are checked; none when it is not JSON. */
export const payloadJson = Schema.decodeUnknownOption(Schema.Json);

/** Where a value sits: its parent's place in `steps` (-1 for the root) and its own step. */
interface Step {
  readonly parent: number;
  readonly step: string;
}

/** How many steps of a place a refusal names: the deepest ones, after "…" for the rest. */
const PLACE_STEPS = 32;

/** The place of `steps[at]` as positions only (`/2/{0}`), built only once a key is found. */
const placeOf = (steps: readonly Step[], at: number): string => {
  const parts: string[] = [];
  for (let next = steps[at]; next !== undefined; next = steps[next.parent]) {
    parts.push(next.step);
  }
  const named = parts.slice(0, PLACE_STEPS).toReversed().join("/");
  return parts.length > PLACE_STEPS ? `/…/${named}` : named || "/";
};

const isJsonObject = (value: Json): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

/** The members of a JSON array or object, each with its step by position; none for the rest. */
const membersOf = (
  value: Json
): readonly (readonly [string, Json, boolean])[] => {
  if (Array.isArray(value)) {
    return value.map((item: Json, index) => [`${index}`, item, false] as const);
  }
  if (isJsonObject(value)) {
    return Object.entries(value).map(
      ([key, item], index) =>
        [`{${index}}`, item, key.includes(BACKSLASH)] as const
    );
  }
  return [];
};

/**
 * Where the first object key with a backslash in it sits in `root`, at any depth, looking at each
 * value once: the place by position (`/2/{0}`: the object member at position 0 of the item at
 * index 2), never the key or anything else of the content.
 */
const firstSuspectKey = (root: Json): Option.Option<string> => {
  const steps: Step[] = [{ parent: -1, step: "" }];
  const pending: { readonly at: number; readonly value: Json }[] = [
    { at: 0, value: root },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const [step, item, suspect] of membersOf(next.value)) {
      steps.push({ parent: next.at, step });
      if (suspect) {
        return Option.some(placeOf(steps, steps.length - 1));
      }
      pending.push({ at: steps.length - 1, value: item });
    }
  }
  return Option.none();
};

/**
 * Where a payload holds an unreadable key, as its contract's key guard says: every key of the raw
 * payload, or (`"read"`) only those of the schema's own encoding of what it decoded. None while
 * payloads are not checked; the caller then reads nothing twice.
 */
export const unreadableBy = (
  keyGuard: KeyGuard | undefined,
  raw: Option.Option<Json>,
  asRead: () => Option.Option<Json>
): Option.Option<string> => {
  if (!guarded || keyGuard === "caller") {
    return Option.none();
  }
  if (keyGuard !== "read") {
    return raw.pipe(Option.flatMap((value) => firstSuspectKey(value)));
  }
  // What the schema read, encoded again: one that does not encode, or not to JSON, is refused.
  return Option.match(asRead(), {
    onNone: () => Option.some("/"),
    onSome: (value) => firstSuspectKey(value),
  });
};

/**
 * Where `value` holds an object key with a backslash in it, while payloads are checked: for a
 * caller that took a payload unchecked (`keyGuard: "caller"`) and checks each item it keeps,
 * skipping one that holds such a key. None while payloads are not checked.
 */
export const unreadableKeyIn = (value: Json): Option.Option<string> =>
  guarded ? firstSuspectKey(value) : Option.none();
