// What the withheld tests look for: the fake's person and tracked phone, named and placed with
// "zq", which no hex id or time holds, so a whole answer can be searched for them.
import assert from "node:assert/strict";

import { Result } from "effect";

export const PERSON = "fake:person.zq";
export const TRACKER = "fake:device_tracker.zq_phone";
export const LOCK = "fake:lock.front_door";

/** Nothing of the person or the tracked phone anywhere in an answer: id, name or state. */
export const noPresence = (serialized: string) => {
  assert.doesNotMatch(serialized, /zq/iu);
};

/** A failed answer's tag, and the kind of thing it names when it names one. */
export const failureOf = <A, E extends { readonly _tag: string }>(
  result: Result.Result<A, E>
) => {
  assert.ok(Result.isFailure(result), "it answered");
  const { failure } = result;
  return {
    _tag: failure._tag,
    kind: "kind" in failure ? failure.kind : undefined,
  };
};
