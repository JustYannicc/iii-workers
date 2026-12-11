// Proof on an engine with iii's `database` worker (a scratch engine: the engine the workers run on
// has none): effect/cluster's SingleRunner, a Singleton and ClusterWorkflowEngine inside one worker,
// with cluster's SQL storage on the worker, across two lifetimes of the runner. A stored reply
// answers a repeated message and a finished workflow after the restart. The tables go at the end.
import { Deferred, Effect, Exit, Layer, Option } from "effect";
import { Singleton } from "effect/cluster";
import { SqlClient } from "effect/sql";
import { call, layer as worker } from "iii-effect";

import * as Database from "../src/database.ts";
import { layer } from "../src/sql-client.ts";
import {
  Account,
  accountLayer,
  makeRuns,
  singleRunner,
  Transfer,
  transferLayer,
} from "../tests/support/map-sql-cluster.ts";

const NAME = `effx-cluster-${process.pid}`;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const connection = worker({
  description: "Live check of effect/cluster on the database worker.",
  name: NAME,
  version: "0.0.0-live",
});

const runs = makeRuns();
// One lifetime of the runner: its own SqlClient, sharding and workflow engine on the worker's database.
const runner = Layer.mergeAll(accountLayer(runs), transferLayer(runs)).pipe(
  Layer.provideMerge(singleRunner(layer({ nested: "join" })))
);

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* timedRun() {
    const before = performance.now();
    const out = yield* effect;
    return { ms: Math.round(performance.now() - before), out };
  });

const firstLifetime = Effect.gen(function* firstLifetime() {
  const ran = yield* Deferred.make<string>();
  const { ms, out } = yield* timed(
    Effect.gen(function* first() {
      const accounts = yield* Account.client;
      const one = yield* accounts("a").Deposit({ amount: 5, ref: "x1" });
      const two = yield* accounts("a").Deposit({ amount: 7, ref: "x2" });
      const transfer = yield* Transfer.execute({ id: "t1" });
      const singleton = yield* Deferred.await(ran);
      return { one, singleton, transfer, two };
    }).pipe(
      Effect.provide(
        Singleton.make("ledger-sweeper", Deferred.succeed(ran, "ran")).pipe(
          Layer.provideMerge(runner)
        )
      )
    )
  );
  check(
    "SingleRunner on the worker: deposits in order, the singleton ran, the workflow finished",
    out.one === 5 &&
      out.two === 12 &&
      out.singleton === "ran" &&
      out.transfer === "t1: moved 7",
    `${JSON.stringify(out)} in ${ms} ms, from building the runner to closing it`
  );
});

const secondLifetime = Effect.gen(function* secondLifetime() {
  const { ms, out } = yield* timed(
    Effect.gen(function* second() {
      const accounts = yield* Account.client;
      const repeat = yield* accounts("a").Deposit({ amount: 5, ref: "x1" });
      const transfer = yield* Transfer.execute({ id: "t1" });
      return { repeat, transfer };
    }).pipe(Effect.provide(runner))
  );
  check(
    "after a restart, stored replies answer and no handler runs again",
    out.repeat === 5 &&
      out.transfer === "t1: moved 7" &&
      runs.deposits === 2 &&
      runs.activities === 1,
    `${JSON.stringify(out)}, ${runs.deposits} deposits and ${runs.activities} activity runs in all, ${ms} ms`
  );
});

const cleanUp = Effect.gen(function* cleanUp() {
  const { tables } = yield* call(Database.listTables, {});
  const ours = tables
    .map((table) => table.name)
    .filter((name) => name.startsWith("cluster_"));
  check(
    "cluster's storage made its tables in the worker's database",
    ours.length > 0,
    ours.join(", ")
  );
  const sql = yield* SqlClient.SqlClient;
  for (const table of ours) {
    yield* sql`DROP TABLE IF EXISTS ${sql(table)}`;
  }
  const after = yield* call(Database.listTables, {});
  const left = after.tables
    .map((table) => table.name)
    .filter((name) => name.startsWith("cluster_"));
  check("every cluster table is gone", left.length === 0, left.join(", "));
}).pipe(Effect.provide(layer()));

const main = Effect.gen(function* main() {
  const probe = yield* call(Database.listTables, {}).pipe(
    Effect.map(() => true),
    Effect.catchIf(
      (failed) => failed.code === "function_not_found",
      () => Effect.succeed(false)
    )
  );
  if (!probe) {
    return Option.some(
      "the engine in III_URL has no database worker: database::listTables is not there"
    );
  }
  const before = yield* call(Database.listTables, {});
  if (before.tables.some((table) => table.name.startsWith("cluster_"))) {
    return Option.some(
      "this database already has cluster_ tables, which the script would drop; use a scratch database"
    );
  }
  yield* Effect.andThen(firstLifetime, secondLifetime).pipe(
    Effect.ensuring(Effect.orDie(cleanUp))
  );
  return Option.none<string>();
});

const exit = await Effect.runPromiseExit(main.pipe(Effect.provide(connection)));
if (Exit.isSuccess(exit) && Option.isSome(exit.value)) {
  console.error(exit.value.value);
  process.exit(2);
}
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures.push("the script failed");
}
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
