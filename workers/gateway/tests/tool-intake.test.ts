import assert from "node:assert/strict";

import type { Principal } from "access/client";
import { Effect, Layer } from "effect";
import { testLayer } from "iii-effect";
import * as Sql from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { productionToolIntake } from "../src/team/tool-intake.ts";

const principal: Principal = {
  caller: "member",
  credential: "grant",
  team: "",
  admin: false,
  expiresAt: Date.now() + 60_000,
  maxConcurrent: 1,
  entitlements: [],
  directoryRevision: 1,
  directoryHistory: "a".repeat(64),
};

const sql = Layer.merge(Sql.layer(), databaseInMemory().layer).pipe(
  Layer.provideMerge(testLayer())
);

// Records every step the production intake takes, in order.
const harness = (prepared: Effect.Effect<void, unknown>) => {
  const steps: string[] = [];
  const intake = productionToolIntake(
    {
      consumeTools: async () => {
        steps.push("consume");
        return await Promise.resolve(principal);
      },
    },
    {
      prepare: () =>
        Effect.sync(() => {
          steps.push("prepare");
        }).pipe(
          Effect.andThen(prepared),
          Effect.as(() => {
            steps.push("hold");
            return {
              invalidate: () => {
                steps.push("lost");
              },
              release: () => {
                steps.push("release");
              },
              accept: (caller, body, revision, history) =>
                Effect.sync(() => {
                  assert.equal(caller, principal.caller);
                  assert.deepEqual(body, []);
                  assert.equal(revision, principal.directoryRevision);
                  assert.equal(history, principal.directoryHistory);
                  steps.push("count");
                  return true;
                }),
            };
          })
        ),
    },
    async (effect, signal) =>
      await Effect.runPromise(effect.pipe(Effect.provide(sql)), { signal })
  );
  return { steps, intake };
};

test("the admission week is recorded before the week is held and Access is asked", async () => {
  const { steps, intake } = harness(Effect.void);
  assert.equal(await intake("k", [], new AbortController().signal), true);
  assert.deepEqual(steps, ["prepare", "hold", "consume", "count", "release"]);
});

test("a failed preparation asks Access nothing and holds, loses and retries nothing", async () => {
  const { steps, intake } = harness(Effect.fail("unprepared"));
  await assert.rejects(intake("k", [], new AbortController().signal));
  assert.deepEqual(steps, ["prepare"]);
});

test("a caller gone before Access is asked consumes no claim", async () => {
  const stop = new AbortController();
  const { steps, intake } = harness(
    Effect.sync(() => {
      stop.abort();
    })
  );
  await assert.rejects(intake("k", [], stop.signal));
  assert.deepEqual(steps, ["prepare"]);
});
