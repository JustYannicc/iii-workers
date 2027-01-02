// How often one key check waits for the database. Every admission makes one in
// its turn, and the directory's row serves one check at a time.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import { test } from "vitest";

import { store } from "../src/store.ts";
import { postgresWithLoss } from "./postgres.ts";
import { policy } from "./write-fixture.ts";

test("a key check waits for the database five times", async () => {
  let trips = 0;
  const database = postgresWithLoss(() => {
    trips += 1;
    return false;
  });
  await Effect.runPromise(
    Effect.gen(function* checkKey() {
      yield* createLeaseTable;
      const token = yield* acquire("example", randomUUID(), 60_000);
      const directory = store(policy, check(token));
      yield* directory.initialize;
      const from = trips;
      yield* directory.transact(({ state }) => state.revision, "read");
      // BEGIN, the lease, the directory with its version, the lease, COMMIT.
      console.log(`a key check: ${trips - from} round trips`);
      assert.ok(trips - from <= 5, `${trips - from} round trips`);
    }).pipe(Effect.provide(database))
  );
});
