// The watch's records go when the person removes the account they were read from, and stay when
// it is only renamed. connect, Google and state stand in; the poll and the look are the worker's.
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { asSent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";
import { test } from "vitest";

import { eventChanged, onAccountRemoved } from "../src/contracts.ts";
import { eventWatch, forgetting } from "../src/event-watch.ts";
import { settings } from "../src/settings.ts";

const Listed = Schema.Struct({ keys: Schema.Array(Schema.String) });

const world = () => {
  const connected = connectAccounts("google-calendar", "google");
  connected.add("work");
  const state = memoryState();
  const google = serve(
    implement(request, (given) =>
      Effect.sync(() => ({
        account: asSent(given).account ?? "work",
        body: {
          items: [],
          nextSyncToken: "s1",
          updated: "2026-12-10T10:00:00Z",
        },
        content_type: "application/json",
        status: 200,
      }))
    )
  );
  const watch = Layer.mergeAll(eventWatch.layer, forgetting).pipe(
    Layer.provide(
      settings.of({
        agendaDays: 7,
        concurrency: 4,
        dueLimit: 1000,
        eventAttempts: 5,
        mostEvents: 250,
        pollSeconds: 60,
        watchAccount: "",
        watchCalendars: [{ calendar: "primary", label: "primary" }],
      })
    )
  );
  return {
    connected,
    kept: () =>
      Schema.decodeUnknownSync(Listed)(
        state("state::list_keys", { scope: "changes" })?.value
      ).keys.length,
    run: async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        program.pipe(
          Effect.provide(
            Layer.mergeAll(watch, google, connected.layer).pipe(
              Layer.provideMerge(
                testLayer({ observed: (id) => id === eventChanged.id, state })
              )
            )
          )
        )
      ),
  };
};

const told = call(onAccountRemoved, {
  input: { account: "work", service: "google", status: "removed" },
});

test("a removed account's sync token and due list go", async () => {
  const at = world();
  await at.run(call(eventWatch.spec, {}));
  assert.equal(at.kept(), 2);
  at.connected.remove("work");
  assert.deepEqual(await at.run(told), {
    forgotten: 1,
    missing: 0,
    waiting: 0,
  });
  assert.equal(at.kept(), 0);
});

test("a renamed account's stay", async () => {
  const at = world();
  await at.run(call(eventWatch.spec, {}));
  at.connected.rename("work", "office");
  await at.run(told);
  assert.equal(at.kept(), 2);
});
