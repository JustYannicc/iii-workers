// With payloads off, as this worker runs: a function that ran and whose answer its contract does not
// take tells its caller so, and neither the caller nor the record is told what the answer held.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import {
  CallFailed,
  call,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import { test } from "vitest";

import { listItems, onAccountRemoved } from "../src/contracts.ts";

const WORDS = "A person's shopping";
const answering = serve(
  implement(listItems, () =>
    Effect.succeed({
      items: [{ id: "i-1", name: WORDS, price: 1.5 }],
      next_cursor: null,
    })
  ),
  implement(onAccountRemoved, () =>
    Effect.succeed({ forgotten: 0.5, missing: 0, waiting: 0 })
  )
);

test("a change says that it ran, a read that it may be called again, and the record is a fault's", async () => {
  const events: unknown[] = [];
  const live = answering.pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const [changed, read] = await Effect.runPromise(
    Effect.all([
      Effect.flip(call(onAccountRemoved, {})),
      Effect.flip(call(listItems, {})),
    ]).pipe(Effect.provide(live))
  );
  assert.ok(changed instanceof CallFailed && read instanceof CallFailed);
  assert.deepEqual(
    [changed.code, read.code],
    ["answer_unwritten", "answer_unwritten"]
  );
  assert.match(
    changed.message,
    /ran, and its answer .* \(at forgotten\): .* look before calling it again/u
  );
  assert.match(read.message, /\(at items\[0\]\.price\): it only reads/u);
  await Effect.runPromise(waitFor("both events", () => events.length === 2));
  const said = JSON.stringify(events);
  assert.match(said, /"outcome":"failure"/u);
  assert.match(said, /at items\[0\]\.price/u);
  assert.doesNotMatch(`${said}${read.message}`, /shopping/u);
});
