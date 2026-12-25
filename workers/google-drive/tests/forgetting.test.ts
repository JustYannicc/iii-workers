// What the file event keeps about an account goes when the person removes it, another account's
// stays, and a rename deletes nothing. connect, Drive and state stand in; the poll and the look
// are the worker's.
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { asSent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";
import { test } from "vitest";

import { fileChanged, onAccountRemoved } from "../src/contracts.ts";
import { fileEvents, forgetting } from "../src/events.ts";
import { settings } from "../src/settings.ts";

const Listed = Schema.Struct({ keys: Schema.Array(Schema.String) });

const world = () => {
  const connected = connectAccounts("google-drive", "google");
  connected.add("work");
  connected.add("home");
  const state = memoryState();
  const drive = serve(
    implement(request, (given) =>
      Effect.sync(() => ({
        account: asSent(given).account ?? "work",
        body: { newStartPageToken: "t1", startPageToken: "t0" },
        status: 200,
      }))
    )
  );
  const watch = Layer.mergeAll(fileEvents.layer, forgetting).pipe(
    Layer.provide(
      settings.of({
        dueLimit: 1000,
        eventAccounts: [],
        eventAttempts: 5,
        maxChars: 100_000,
        pollSeconds: 60,
      })
    )
  );
  return {
    connected,
    kept: () =>
      Schema.decodeUnknownSync(Listed)(
        state("state::list_keys", { scope: "changes" })?.value
      ).keys.toSorted(),
    run: async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        program.pipe(
          Effect.provide(
            Layer.mergeAll(watch, drive, connected.layer).pipe(
              Layer.provideMerge(
                testLayer({ observed: (id) => id === fileChanged.id, state })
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
/** An account's two records: the cursor, and what is due behind it. */
const recordsOf = (name: string) => [
  `${fileChanged.id}/${name}`,
  `${fileChanged.id}/${name}#due`,
];

test("a removed account's page token, remembered files and due list go, another account's stay", async () => {
  const at = world();
  // A starting point, then a look that moves on from it.
  await at.run(
    Effect.all([call(fileEvents.spec, {}), call(fileEvents.spec, {})])
  );
  assert.deepEqual(at.kept(), [...recordsOf("home"), ...recordsOf("work")]);
  at.connected.remove("work");
  assert.deepEqual(await at.run(told), {
    forgotten: 1,
    missing: 0,
    waiting: 0,
  });
  assert.deepEqual(at.kept(), recordsOf("home"));
});

test("a renamed account's records stay", async () => {
  const at = world();
  await at.run(call(fileEvents.spec, {}));
  at.connected.rename("work", "office");
  await at.run(told);
  assert.deepEqual(at.kept(), [...recordsOf("home"), ...recordsOf("work")]);
});
