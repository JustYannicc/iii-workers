// A payload whose object key cannot be read reliably on this runtime is refused; see the
// self-test. It runs once, when this module loads, and its answer holds for the process: on a
// runtime that passes it nothing is refused. It needs no Node, so a page in a browser uses it too.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const BACKSLASH = "\\";
const TAB = 9;
const SELF_TEST_KEY = "iii-effect-key-self-test";

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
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

/** Whether this runtime fails the self-test, so payloads with a backslash in a key are refused. */
export const keysGuarded = !selfTest();

/** What a refusal says, after the function's id and what was refused. */
export const KEY_NOT_READABLE =
  "key not readable on this runtime: a payload whose object key cannot be read reliably on this runtime is refused (see iii-effect's key self-test)";

/**
 * Where the first object key with a backslash in it sits, as positions only (`/2/{0}`: the object
 * member at position 0 of the item at index 2), so the path names no content.
 */
const firstSuspectKey = (value: Json): Option.Option<string> => {
  const pending: { readonly at: string; readonly value: Json }[] = [
    { at: "", value },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const here = next;
    if (isList(here.value)) {
      for (const [index, item] of here.value.entries()) {
        pending.push({ at: `${here.at}/${index}`, value: item });
      }
    } else if (isObject(here.value)) {
      for (const [index, [key, item]] of Object.entries(here.value).entries()) {
        const at = `${here.at}/{${index}}`;
        if (key.includes(BACKSLASH)) {
          return Option.some(at);
        }
        pending.push({ at, value: item });
      }
    }
  }
  return Option.none();
};

/** A payload as JSON, for `unreadableKey`; one that is not JSON is none. */
export const payloadJson = Schema.decodeUnknownOption(Schema.Json);

/**
 * On a runtime that fails the self-test, where a payload holds an object key with a backslash in
 * it, at any depth; on one that passes, or for a payload that is not JSON (its schema refuses it),
 * none.
 */
export const unreadableKey = (
  payload: Option.Option<Json>
): Option.Option<string> =>
  keysGuarded
    ? payload.pipe(Option.flatMap((value) => firstSuspectKey(value)))
    : Option.none();
