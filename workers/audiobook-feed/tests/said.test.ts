// A call that repeats says its failure once per change, and once when it clears: never the same
// failure on every repeat, and never nothing.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { sayCleared, sayFailure } from "../src/said.ts";

test("a failure is said when new or changed, once when it clears, and not again while unchanged", async () => {
  const said = await Effect.runPromise(
    Effect.all([
      sayFailure("sync", { message: "connect is away" }),
      sayFailure("sync", { message: "connect is away" }),
      sayFailure("sync", { message: "storage is away" }),
      sayCleared("sync"),
      sayCleared("sync"),
      sayFailure("sync", { message: "connect is away" }),
    ])
  );
  assert.deepEqual(said, [true, false, true, true, false, true]);
});

test("each thing a call is about is kept apart", async () => {
  const said = await Effect.runPromise(
    Effect.all([
      sayFailure("copy of B000000051", { message: "refused" }),
      sayFailure("copy of B000000052", { message: "refused" }),
      sayFailure("copy of B000000051", { message: "refused" }),
    ])
  );
  assert.deepEqual(said, [true, true, false]);
});
