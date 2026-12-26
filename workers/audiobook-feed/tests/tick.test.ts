// When the sync runs: a tick every five minutes, on the test's clock. The audible worker and connect
// stand in, iii's state is the test layer's own.
import assert from "node:assert/strict";

import { listLibrary, ServiceRefused } from "audible/contracts";
import { getAccount } from "connect/contracts";
import { ServiceUnavailable } from "connect/service-contract";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve, testLayer } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import { settings } from "../src/settings.ts";
import { SCOPE } from "../src/store.ts";
import { syncLive } from "../src/sync.ts";
import { tick } from "../src/tick.ts";

const defaults = Schema.decodeUnknownSync(settings.schema)({ copy: "all" });

/** What the audible worker does when it is asked for the library. */
type Answers = "breaks" | "connect away" | "refuses" | "works";

const answered = Effect.fnUntraced(function* answered(how: Answers) {
  if (how === "breaks") {
    return yield* Effect.die(new Error("the audible worker broke"));
  }
  if (how === "connect away") {
    return yield* new ServiceUnavailable({
      reason: "connect did not answer",
      service: "Audible",
    });
  }
  if (how === "refuses") {
    return yield* new ServiceRefused({
      reason: "refused",
      service: "Audible",
      status: 403,
    });
  }
  return { items: [] };
});

// The worker remembers its last sync for as long as it runs, so each test starts a day later.
let day = Date.UTC(2026, 0, 1);

/** Whether each tick, five minutes after the other, asked for the library. */
const asksAt = async (answers: readonly Answers[]) => {
  day += 24 * 3_600_000;
  const start = day;
  let asked = 0;
  let how: Answers = "works";
  const standIns = serve(
    implement(listLibrary, () =>
      Effect.suspend(() => {
        asked += 1;
        return answered(how);
      })
    ),
    implement(getAccount, ({ service }) =>
      Effect.succeed({
        account: "work",
        account_id: "an-id",
        connected_at: "2026-01-01T00:00:00.000Z",
        default: true,
        identity: { id: "1", name: "someone@example.com" },
        labels: [],
        scopes: [],
        service,
        services: [service],
        sign_in_url: "http://127.0.0.1:3111/connect/start",
        status: "connected" as const,
      })
    )
  );
  const layer = Layer.mergeAll(standIns, serve(syncLive), tick.layer).pipe(
    Layer.provide(
      Layer.mergeAll(settings.of(defaults), keyValueStore({ scope: SCOPE }))
    ),
    Layer.provideMerge(testLayer({ name: "audiobook-feed" })),
    Layer.provideMerge(TestClock.layer())
  );
  return await Effect.runPromise(
    Effect.gen(function* ticks() {
      const seen: boolean[] = [];
      for (const [at, next] of answers.entries()) {
        how = next;
        const before = asked;
        const time = start + at * 5 * 60_000;
        yield* TestClock.setTime(time);
        yield* fire(tick, new Date(time));
        seen.push(asked > before);
      }
      return seen;
    }).pipe(Effect.provide(layer))
  );
};

test("a sync that could not begin is tried again at the next tick, and then once an interval", async () => {
  assert.deepEqual(
    await asksAt(["breaks", "connect away", "works", "works", "works"]),
    [true, true, true, false, false]
  );
});

test("a sync Audible refused has run: the next one comes an interval later", async () => {
  assert.deepEqual(await asksAt(["refuses", "works"]), [true, false]);
});
