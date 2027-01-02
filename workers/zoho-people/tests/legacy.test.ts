import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, testLayer } from "iii-effect";
import { stateKeys, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { forgetOldOwners } from "../src/legacy.ts";

test("starting twice forgets old website owners only once and leaves other scopes alone", async () => {
  const old = "zoho-people.web";
  const other = "unrelated";
  const left = await Effect.runPromise(
    Effect.gen(function* check() {
      for (const scope of [old, other]) {
        yield* call(stateSet, { scope, key: "site", value: "previous" });
      }
      yield* call(stateSet, { scope: old, key: "another", value: "previous" });
      const first = yield* forgetOldOwners;
      const again = yield* forgetOldOwners;
      return {
        first,
        again,
        old: yield* call(stateKeys, { scope: old }),
        other: yield* call(stateKeys, { scope: other }),
      };
    }).pipe(Effect.provide(testLayer({ name: "zoho-people" })))
  );
  assert.deepEqual(left, {
    first: true,
    again: false,
    old: { keys: [] },
    other: { keys: ["site"] },
  });
});
