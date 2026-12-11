// What Effect's transaction and query helpers do on the `database` worker's SqlClient, against the
// node:sqlite stand-in: `afterCommit`, nested levels, `.stream`, and `sql.reactive`.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Deferred, Effect, Fiber, Layer, Ref, Schema, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient } from "effect/sql";
import { call, defineFunction, implement, observe, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import * as Sql from "../src/sql-client.ts";
import { databaseInMemory } from "./support/database.ts";
import { testWorker } from "./support/test-worker.ts";
import { until } from "./support/wait.ts";

const setup = (options: Sql.Options = {}) => {
  const database = databaseInMemory();
  const live = Layer.merge(Sql.layer(options), database.layer).pipe(
    Layer.provideMerge(testWorker())
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient | IIIWorker>
  ) => await Effect.runPromise(Effect.provide(effect, live));
  return { ...database, run };
};

const count = Effect.gen(function* countRows() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ n: number }>`SELECT count(*) AS n FROM t`;
  return row?.n ?? -1;
});

await test("afterCommit runs once the worker committed, outside the transaction, and not after a rollback", async () => {
  const { calls, run } = setup();
  const out = await run(
    Effect.gen(function* afterCommit() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      calls.length = 0;
      const seen: { at: number; rows: number }[] = [];
      yield* sql.withTransaction(
        Effect.andThen(
          sql`INSERT INTO t (n) VALUES (1)`,
          sql.afterCommit(
            // Runs without the transaction: its read is a plain database::query.
            Effect.flatMap(Effect.orDie(count), (rows) =>
              Effect.sync(() => seen.push({ at: calls.length, rows }))
            )
          )
        )
      );
      const committed = calls.map(({ id }) => id);
      yield* Effect.exit(
        sql.withTransaction(
          Effect.andThen(
            sql.afterCommit(Effect.sync(() => seen.push({ at: -1, rows: -1 }))),
            Effect.fail("boom")
          )
        )
      );
      return { committed, seen };
    })
  );
  assert.deepEqual(out.committed, [
    "database::beginTransaction",
    "database::transactionExecute",
    "database::commitTransaction",
    "database::query",
  ]);
  // The callback's read is the fourth call, after the commit, and sees the committed row.
  assert.deepEqual(out.seen, [{ at: 4, rows: 1 }]);
});

await test('with nested: "join", an inner level\'s afterCommit waits for the outer commit, and a failed inner level drops every callback', async () => {
  const { run } = setup({ nested: "join" });
  const out = await run(
    Effect.gen(function* joined() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      const order: string[] = [];
      const mark = (label: string) =>
        Effect.sync(() => {
          order.push(label);
        });
      yield* sql.withTransaction(
        Effect.gen(function* outer() {
          yield* sql.withTransaction(sql.afterCommit(mark("inner callback")));
          yield* mark("outer body ends");
        })
      );
      const failed = yield* Effect.flip(
        sql.withTransaction(
          Effect.andThen(
            sql.afterCommit(mark("outer callback of a failed transaction")),
            Effect.ignore(
              sql.withTransaction(
                Effect.andThen(
                  sql.afterCommit(mark("inner callback of a failed level")),
                  Effect.fail("inner")
                )
              )
            )
          )
        )
      );
      return { failed: failed.message, order };
    })
  );
  assert.deepEqual(out.order, ["outer body ends", "inner callback"]);
  assert.match(out.failed, /joined inner transaction failed/u);
});

await test("statement.stream is one database::query whose whole result streams from memory, capped by maxRows", async () => {
  const { calls, run } = setup({ maxRows: 50 });
  const out = await run(
    Effect.gen(function* streamed() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      yield* sql`INSERT INTO t (n) WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 40) SELECT x FROM c`;
      calls.length = 0;
      const pulled = yield* Ref.make(0);
      const firstTwo = yield* sql<{
        n: number;
      }>`SELECT n FROM t ORDER BY n`.stream.pipe(
        Stream.tap(() => Ref.update(pulled, (n) => n + 1)),
        Stream.take(2),
        Stream.runCollect
      );
      const plain = calls.map(({ id }) => id);
      yield* sql`INSERT INTO t (n) WITH RECURSIVE c(x) AS (SELECT 41 UNION ALL SELECT x + 1 FROM c WHERE x < 60) SELECT x FROM c`;
      const tooMany = yield* Effect.flip(
        Stream.runCollect(sql`SELECT n FROM t`.stream)
      );
      calls.length = 0;
      const inTransaction = yield* sql.withTransaction(
        Stream.runCount(sql`SELECT n FROM t`.stream)
      );
      return {
        firstTwo,
        inTransaction,
        plain,
        pulled: yield* Ref.get(pulled),
        tooMany: tooMany.message,
        transactionCalls: calls.map(({ id }) => id),
      };
    })
  );
  assert.deepEqual(out.firstTwo, [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(out.plain, ["database::query"]);
  // All 40 rows were fetched in one call; only two were pulled through the stream.
  assert.equal(out.pulled, 2);
  assert.equal(out.tooMany, "the result has more rows than maxRows allows");
  // A transaction's reads have no cap: all 60 rows in one transactionQuery.
  assert.equal(out.inTransaction, 60);
  assert.deepEqual(out.transactionCalls, [
    "database::beginTransaction",
    "database::transactionQuery",
    "database::commitTransaction",
  ]);
});

await test("sql.reactive runs again after a mutation's transaction commits, not before", async () => {
  const { run } = setup();
  const out = await run(
    Effect.gen(function* reactive() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      const seen: number[] = [];
      const fiber = yield* sql.reactive(["t"], count).pipe(
        Stream.tap((n) => Effect.sync(() => seen.push(n))),
        Stream.take(2),
        Stream.runDrain,
        Effect.forkChild
      );
      yield* until("the first run", () => seen.length === 1);
      const inside = yield* Deferred.make<readonly number[]>();
      yield* sql.withTransaction(
        Effect.andThen(
          // Read from the transaction's context, which defers the invalidation to the commit.
          Reactivity.mutation(sql`INSERT INTO t (n) VALUES (1)`, ["t"]),
          Deferred.succeed(inside, [...seen])
        )
      );
      yield* Fiber.join(fiber);
      return { beforeCommit: yield* Deferred.await(inside), seen };
      // Effect's shared layer memo makes this the same Reactivity that `Sql.layer` gave the client.
    }).pipe(Effect.provide(Reactivity.layer))
  );
  assert.deepEqual(out.beforeCommit, [0]);
  assert.deepEqual(out.seen, [0, 1]);
});

// The design for writes made by other workers: an observer of `database::on-row-changed` whose
// target invalidates the table's key. The target's input is the event as the worker sends it.
const rowsChanged = defineFunction({
  description: "Invalidates the reactive queries of a table that changed.",
  id: "effx-sql::rows-changed",
  input: Schema.Struct({
    input: Schema.Struct({ op: Schema.String, table: Schema.String }),
  }),
  output: Schema.Struct({}),
});

await test("an observer of database::on-row-changed that calls Reactivity.invalidate reruns sql.reactive", async () => {
  const database = databaseInMemory();
  const observed: unknown[] = [];
  // The client and the observer's target share one Reactivity, so `Sql.make` instead of `layer`.
  const client = Layer.effect(SqlClient.SqlClient, Sql.make());
  const target = serve(
    implement(rowsChanged, ({ input }) =>
      Reactivity.Reactivity.pipe(
        Effect.flatMap((service) => service.invalidate([input.table])),
        Effect.as({})
      )
    )
  );
  const live = Layer.mergeAll(client, target, database.layer).pipe(
    Layer.provideMerge(Reactivity.layer),
    Layer.provideMerge(
      testWorker({
        // What the observer asked the database worker for.
        onObserve: (made) => {
          observed.push(made);
        },
      })
    )
  );
  const out = await Effect.runPromise(
    Effect.gen(function* design() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      yield* observe(
        {
          args: {
            db: "primary",
            ops: ["insert", "update", "delete"],
            table: "t",
          },
          capture: ["input"],
          function_id: "database::on-row-changed",
        },
        rowsChanged
      );
      const seen: number[] = [];
      const fiber = yield* sql.reactive(["t"], count).pipe(
        Stream.tap((n) => Effect.sync(() => seen.push(n))),
        Stream.take(2),
        Stream.runDrain,
        Effect.forkChild
      );
      yield* until("the first run", () => seen.length === 1);
      // A write the reactive query's own client never sees: another worker's, straight to SQLite.
      database.main.exec("INSERT INTO t (n) VALUES (1)");
      // Observers never fire on the test layer, so the test fires the target as the engine would.
      yield* call(rowsChanged, { input: { op: "insert", table: "t" } });
      yield* Fiber.join(fiber);
      return seen;
    }).pipe(Effect.scoped, Effect.provide(live))
  );
  assert.deepEqual(out, [0, 1]);
  assert.deepEqual(observed, [
    {
      options: {},
      source: {
        args: {
          db: "primary",
          ops: ["insert", "update", "delete"],
          table: "t",
        },
        capture: ["input"],
        function_id: "database::on-row-changed",
      },
      target: "effx-sql::rows-changed",
    },
  ]);
});
