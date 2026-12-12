// An account's change is raised once; when the raise is refused or fails, the call's wide event
// says why instead of the change being lost without a word.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { saveAccount } from "../src/records.ts";

/** Saves one account's new state, as every account function does. */
const save = defineFunction({
  description: "Saves an account's state.",
  id: "web-sessions::save-now",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

await test("an on-changed that cannot be raised leaves its reason on the call's wide event", async () => {
  const events: WideEvent[] = [];
  // No on-changed is served on this worker, so the raise fails as a refused one would.
  const worker = serve(
    implement(save, () =>
      saveAccount({
        account: "personal",
        site: "stand-in",
        state: "connected",
      }).pipe(Effect.as({}), Effect.orDie)
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  await Effect.runPromise(call(save, {}).pipe(Effect.provide(worker)));
  const saved = events.find((e) => JSON.stringify(e).includes(save.id));
  assert.ok(saved !== undefined, "the save's wide event");
  assert.match(JSON.stringify(saved), /"changed_not_raised":"[^"]+"/u);
});
