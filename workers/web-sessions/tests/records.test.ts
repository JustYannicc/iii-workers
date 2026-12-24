// An account's change is raised once; when the raise is refused or fails, the call's wide event
// says why instead of the change being lost without a word.
import assert from "node:assert/strict";

import { Effect, Layer, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { stateGet } from "iii-effect/state";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { findAccount, saveAccount } from "../src/records.ts";

/** Saves one account's new state, as every account function does. */
const save = defineFunction({
  description: "Saves an account's state.",
  id: "web-sessions::save-now",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

test("an on-changed that cannot be raised leaves its reason on the call's wide event", async () => {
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

test("when a connected sign-in ends is kept in a field an older web-sessions reads too", async () => {
  const kept = await Effect.runPromise(
    Effect.gen(function* roundTrip() {
      const account = {
        account: "personal",
        ends_at: "2033-05-18T03:33:20.000Z",
        site: "stand-in",
        state: "connected",
      } as const;
      yield* saveAccount(account);
      const stored = yield* call(stateGet, {
        key: "stand-in/personal",
        scope: "web-sessions.accounts",
      });
      const read = yield* findAccount("stand-in", "personal");
      assert.deepEqual(Option.getOrUndefined(read), account);
      return stored;
    }).pipe(Effect.provide(testLayer()))
  );
  assert.deepEqual(kept, {
    account: "personal",
    fix: "This sign-in does not renew itself. It ends at 2033-05-18T03:33:20.000Z",
    site: "stand-in",
    state: "connected",
  });
});
