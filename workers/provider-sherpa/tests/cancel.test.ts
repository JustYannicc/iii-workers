// What the worker tells python/run.py when nobody waits for an answer any more, over the real
// line protocol; tests/fixtures/patient-engine.ts is at the other end.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { Effect, Fiber } from "effect";
import { test } from "vitest";

import { Engine, engineLive } from "../src/engine.ts";

const patient = fileURLToPath(
  new URL("fixtures/patient-engine.ts", import.meta.url)
);

test("a reading that is given up is taken back, by its id", async () => {
  const program = Effect.gen(function* giveUp() {
    const engine = yield* Engine;
    const reading = yield* engine
      .run("follow", {}, null)
      .pipe(Effect.forkChild({ startImmediately: true }));
    // An answer to something else says that the reading was sent.
    const before = yield* engine.run("speak", {}, null);
    yield* Fiber.interrupt(reading);
    return { after: yield* engine.run("speak", {}, null), before };
  });
  const { after, before } = await Effect.runPromise(
    program.pipe(
      Effect.provide(
        engineLive({ models: "", python: [process.execPath, patient] })
      )
    )
  );
  assert.deepEqual(before, [{ id: 1, op: "follow" }]);
  assert.deepEqual(after, [
    { id: 1, op: "follow" },
    { id: 1, op: "cancel" },
  ]);
});
