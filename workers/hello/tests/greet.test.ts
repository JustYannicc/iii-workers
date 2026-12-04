import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { createLogger } from "evlog";
import { EvlogLogger } from "iii-effect";

import { BlankName } from "../src/contracts.ts";
import { greetLive } from "../src/greet.ts";

// Run the handler with a logger of our own, then read what it added to the wide event.
const runGreet = (name: string) => {
  const logger = createLogger();
  const exit = Effect.runSyncExit(
    greetLive.run({ name }).pipe(Effect.provideService(EvlogLogger, logger))
  );
  return { exit, fields: logger.getContext() };
};

await test("greets the given name and records it on the wide event", () => {
  const { exit, fields } = runGreet("Ada");
  assert.deepEqual(
    exit,
    Effect.runSyncExit(Effect.succeed({ message: "Hello, Ada" }))
  );
  assert.deepEqual(fields.greeting, { name: "Ada" });
});

await test("fails with BlankName for a blank name", () => {
  const { exit } = runGreet("  ");
  assert.ok(exit._tag === "Failure");
  assert.ok(
    exit.cause.reasons.some(
      (reason) => reason._tag === "Fail" && reason.error instanceof BlankName
    )
  );
});
