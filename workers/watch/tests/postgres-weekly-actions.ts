import "iii-effect/private";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { directory } from "./support/monitor-history.ts";
import {
  afterRestore,
  bootstrap,
  boundedActions,
  changedActions,
  retryActions,
  weeklyActions,
} from "./weekly-actions.ts";

const host = process.env.WATCH_TEST_SOCKET;
assert.ok(host !== undefined && host.startsWith("/"));
const connect = (database: string) =>
  PgClient.layer({ host, username: "postgres", database });
const database = connect("postgres");
const restored = connect("restored");
try {
  await Effect.runPromise(bootstrap.pipe(Effect.provide(database)));
  await Effect.runPromise(weeklyActions.pipe(Effect.provide(database)));
  await Effect.runPromise(
    Effect.gen(function* restore() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE DATABASE restored TEMPLATE postgres`;
    }).pipe(Effect.provide(connect("template1")))
  );
  await Effect.runPromise(afterRestore.pipe(Effect.provide(restored)));
  await Effect.runPromise(retryActions.pipe(Effect.provide(restored)));
  await Effect.runPromise(changedActions.pipe(Effect.provide(restored)));
  await Effect.runPromise(boundedActions.pipe(Effect.provide(restored)));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
