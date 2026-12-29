import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import { claimNamespace, privateAccessors } from "iii-effect/private-state";
import { test } from "vitest";

import { checkNamespace } from "../src/store.ts";

const scopes = ["inbox.questions", "inbox.delivery"];
const functions = Object.values(privateAccessors("inbox", Schema.Unknown)).map(
  ({ id }) => id
);

const install = (name: string, result: typeof claimNamespace.output.Type) => {
  const calls: (typeof claimNamespace.input.Type)[] = [];
  const state = serve(
    implement(claimNamespace, (input) => {
      calls.push(input);
      return Effect.succeed(result);
    })
  );
  const run = async () => {
    await Effect.runPromise(
      checkNamespace.pipe(
        Effect.provide(
          state.pipe(
            Layer.provideMerge(testLayer({ name: "inbox" })),
            Layer.provideMerge(
              ConfigProvider.layer(
                ConfigProvider.fromEnv({ env: { III_WORKER_NAME: name } })
              )
            )
          )
        )
      )
    );
  };
  return { calls, run };
};

test("installation checks both scopes and all private accessors on first boot and restart", async () => {
  await Promise.all(
    [true, false].map(async (claimed) => {
      const { calls, run } = install(claimed ? "" : "inbox", {
        claimed,
        scopes,
        functions,
      });
      await run();
      assert.deepEqual(calls, [{ functions_prefix: "inbox", scopes }]);
    })
  );
  await Promise.all(
    [
      { claimed: true, scopes: scopes.slice(1), functions },
      { claimed: false, scopes, functions: functions.slice(1) },
    ].map(async (result) => {
      await assert.rejects(install("inbox", result).run(), /unavailable/u);
    })
  );
});

test("a different worker name cannot reuse a previous installation's accessors", async () => {
  const { calls, run } = install("alternate", {
    claimed: false,
    scopes,
    functions,
  });
  await assert.rejects(run(), /forbidden/u);
  assert.deepEqual(calls, []);
});
