import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, testLayer, waitFor } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { IIIWorker } from "iii-effect/client";
import { test } from "vitest";

import { status } from "../src/contracts.ts";
import { ledger } from "../src/worker.ts";
import { job, pool } from "./ledger-pool.ts";

const state = call(status, {}).pipe(Effect.map((answer) => answer.state));
const readyAgain = Effect.gen(function* settle() {
  const worker = yield* IIIWorker;
  yield* waitFor(
    "Ledger is ready without another tick",
    state.pipe(
      Effect.map((now) => now === "ready"),
      Effect.orDie,
      Effect.provideService(IIIWorker, worker)
    ),
    { within: "10 seconds" }
  );
});
const worker = testLayer({ name: "ledger" });
const app = ledger(() => worker, true).pipe(Layer.provideMerge(worker));

test("a database away for a moment at the tick is ready again within seconds", async () => {
  const server = await pool();
  await Effect.gen(function* outage() {
    assert.equal(yield* state, "ready");
    yield* Effect.promise(server.away);
    yield* fire(job);
    assert.equal(yield* state, "unavailable");
    yield* Effect.promise(server.back);
    yield* readyAgain;
  }).pipe(Effect.provide(app), Effect.scoped, Effect.runPromise);
});

test("a connection lost in the middle of a sweep is ready again within seconds", async () => {
  const server = await pool();
  await Effect.gen(function* loss() {
    let lost = 0;
    server.loseWhen((message) => {
      if (lost > 0 || !message.includes("DELETE FROM ledger_rates")) {
        return false;
      }
      lost += 1;
      return true;
    });
    yield* fire(job);
    assert.equal(lost, 1);
    assert.equal(yield* state, "unavailable");
    yield* readyAgain;
  }).pipe(Effect.provide(app), Effect.scoped, Effect.runPromise);
});

test.each([
  ["a lost generation", "UPDATE pool_leases SET generation = generation + 1"],
  ["a missing grant", "CREATE ROLE limited; SET ROLE limited"],
  ["a missing table", "DROP TABLE ledger_attempts"],
])("%s is reported at once and opens no further connection", async (_, sql) => {
  const server = await pool();
  await Effect.gen(function* broken() {
    assert.equal(yield* state, "ready");
    yield* Effect.promise(async () => await server.sql(sql));
    const before = server.connections();
    yield* fire(job);
    assert.equal(yield* state, "unavailable");
    // A tick that finds retries running leaves the work to them. This one
    // opens its own session, so none were.
    yield* fire(job);
    assert.equal(server.connections(), before + 2);
    assert.equal(yield* state, "unavailable");
  }).pipe(Effect.provide(app), Effect.scoped, Effect.runPromise);
});
