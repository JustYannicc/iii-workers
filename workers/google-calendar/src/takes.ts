// A field a function does not take is refused by its name. Decoding a call drops such a field, and
// the call would then report a success without what it asked for.
import { Effect, Option, Schema, Struct } from "effect";
import { CurrentInvocation } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { FieldNotTaken } from "./common.ts";

/** What the engine itself puts beside what a caller sent. */
const ENGINES_OWN = "_caller_worker_id";

/** A name a field could have; anything else could be a person's words. */
const NAME = /^[A-Za-z][A-Za-z_]{0,39}$/u;

type Json = typeof Schema.Json.Type;

const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** The fields of `sent` that are not in `taken`, inside lists and objects too. */
const missingFrom = (
  sent: Json,
  taken: Json | undefined
): readonly string[] => {
  if (isList(sent) && isList(taken)) {
    return sent.flatMap((each, at) => missingFrom(each, taken[at]));
  }
  if (!isObject(sent) || !isObject(taken)) {
    return [];
  }
  return Object.entries(sent).flatMap(([name, value]) => {
    if (Object.hasOwn(taken, name)) {
      return missingFrom(value, taken[name]);
    }
    return [NAME.test(name) ? name : "a field of another name"];
  });
};

/** The call without the engine's own field, taken off first: its name is none a field here has. */
const asCalled = (sent: Json): Json =>
  isObject(sent) ? Struct.omit(sent, [ENGINES_OWN]) : sent;

const jsonOf = Schema.decodeUnknownOption(Schema.Json);

/** The fields of `sent` that its contract dropped to make `taken`. */
const droppedFrom = (
  sent: Option.Option<Json>,
  taken: Option.Option<Json>
): readonly string[] =>
  Option.isNone(sent) || Option.isNone(taken)
    ? []
    : [...new Set(missingFrom(asCalled(sent.value), taken.value))];

/** Fails with FieldNotTaken when the call named a field its contract dropped to make `input`. */
export const takesAll = Effect.fnUntraced(function* takesAll<I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I
) {
  const invocation = yield* CurrentInvocation;
  const fields = droppedFrom(jsonOf(invocation?.payload), jsonOf(input));
  if (fields.length > 0) {
    return yield* new FieldNotTaken({ fields, function_id: spec.id });
  }
});
