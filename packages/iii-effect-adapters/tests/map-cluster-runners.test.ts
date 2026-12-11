// effect/cluster inside one worker: TestRunner in memory, and SingleRunner with cluster's SQL
// storage and workflow engine on the `database` worker's SqlClient (the node:sqlite stand-in).
import assert from "node:assert/strict";
import { test } from "node:test";

import { Deferred, Effect, Layer, Schema } from "effect";
import { Singleton, TestRunner } from "effect/cluster";
import { call, defineFunction, implement, serve } from "iii-effect";

import * as Sql from "../src/sql-client.ts";
import { databaseInMemory } from "./support/database.ts";
import {
  Account,
  accountLayer,
  makeRuns,
  singleRunner,
  Transfer,
  transferLayer,
} from "./support/map-sql-cluster.ts";
import { testWorker } from "./support/test-worker.ts";

const deposit = defineFunction({
  description: "Deposits into one account through its cluster entity.",
  id: "effx-cluster::deposit",
  input: Schema.Struct({
    account: Schema.String,
    amount: Schema.Int,
    ref: Schema.String,
  }),
  output: Schema.Struct({ balance: Schema.Int }),
});

const depositLive = implement(deposit, ({ account, amount, ref }) =>
  Effect.gen(function* depositHandler() {
    const accounts = yield* Account.client;
    const balance = yield* accounts(account).Deposit({ amount, ref });
    return { balance };
  }).pipe(Effect.orDie)
);

await test("TestRunner in a served worker: one account's messages run one at a time, and a repeated ref is answered from the first reply", async () => {
  const runs = makeRuns();
  const worker = serve(depositLive).pipe(
    Layer.provideMerge(accountLayer(runs)),
    Layer.provideMerge(TestRunner.layer),
    Layer.provideMerge(testWorker())
  );
  const out = await Effect.runPromise(
    Effect.gen(function* deposits() {
      const balances = yield* Effect.forEach(
        Array.from({ length: 10 }, (_, i) => i + 1),
        (amount) => call(deposit, { account: "a", amount, ref: `r${amount}` }),
        { concurrency: "unbounded" }
      );
      const repeat = yield* call(deposit, {
        account: "a",
        amount: 1000,
        ref: "r1",
      });
      return { balances: balances.map(({ balance }) => balance), repeat };
    }).pipe(Effect.provide(worker))
  );
  assert.equal(Math.max(...out.balances), 55);
  assert.equal(runs.overlap, 1);
  assert.equal(runs.deposits, 10);
  // The repeat ran nothing: its answer is the reply stored for r1.
  assert.equal(out.repeat.balance, out.balances[0]);
});

await test('SingleRunner\'s SQL storage needs nested: "join" for its migrations', async () => {
  const database = databaseInMemory();
  const exit = await Effect.runPromiseExit(
    Effect.void.pipe(
      Effect.provide(
        singleRunner(Sql.layer().pipe(Layer.provideMerge(database.layer))).pipe(
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.equal(exit._tag, "Failure");
  assert.match(String(exit), /SAVEPOINT/u);
});

await test("SingleRunner with SQL storage on the worker: messages, a singleton and a workflow survive a restart of the runner", async () => {
  const database = databaseInMemory();
  const runs = makeRuns();
  const runner = () =>
    Layer.mergeAll(accountLayer(runs), transferLayer(runs)).pipe(
      Layer.provideMerge(
        singleRunner(
          Sql.layer({ nested: "join" }).pipe(Layer.provideMerge(database.layer))
        )
      ),
      Layer.provideMerge(testWorker())
    );
  const singletonRan = await Effect.runPromise(Deferred.make<string>());
  const first = await Effect.runPromise(
    Effect.gen(function* firstRunner() {
      const accounts = yield* Account.client;
      const one = yield* accounts("a").Deposit({ amount: 5, ref: "x1" });
      const two = yield* accounts("a").Deposit({ amount: 7, ref: "x2" });
      const transfer = yield* Transfer.execute({ id: "t1" });
      const singleton = yield* Deferred.await(singletonRan);
      return { one, singleton, transfer, two };
    }).pipe(
      Effect.provide(
        Singleton.make(
          "ledger-sweeper",
          Deferred.succeed(singletonRan, "ran")
        ).pipe(Layer.provideMerge(runner()))
      )
    )
  );
  assert.deepEqual(first, {
    one: 5,
    singleton: "ran",
    transfer: "t1: moved 7",
    two: 12,
  });
  // A second runner on the same database: the stored replies answer, the handlers do not run.
  const second = await Effect.runPromise(
    Effect.gen(function* secondRunner() {
      const accounts = yield* Account.client;
      const repeat = yield* accounts("a").Deposit({ amount: 5, ref: "x1" });
      const transfer = yield* Transfer.execute({ id: "t1" });
      return { repeat, transfer };
    }).pipe(Effect.provide(runner()))
  );
  assert.deepEqual(second, { repeat: 5, transfer: "t1: moved 7" });
  assert.deepEqual(
    { activities: runs.activities, deposits: runs.deposits },
    { activities: 1, deposits: 2 }
  );
  const tables = database.main
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'cluster_%' ORDER BY name"
    )
    .all()
    .map((row) => row.name);
  assert.deepEqual(tables, [
    "cluster_locks",
    "cluster_messages",
    "cluster_migrations",
    "cluster_replies",
    "cluster_runner_migrations",
    "cluster_runners",
  ]);
});
