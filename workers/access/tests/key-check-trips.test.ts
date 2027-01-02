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

import { issue, verify } from "../src/keys.ts";
import { store } from "../src/store.ts";
import { postgresWithLoss } from "./postgres.ts";
import { policy, prepared } from "./write-fixture.ts";

// BEGIN, the lease, the directory with its version, the lease, COMMIT. A key that
// lasts is counted each minute, and that count is written.
test.each([
  ["short", 5],
  ["static", 6],
] as const)(
  "a check of a %s key waits for the database %i times",
  async (kind, most) => {
    let trips = 0;
    const database = postgresWithLoss(() => {
      trips += 1;
      return false;
    });
    await Effect.runPromise(
      Effect.gen(function* checkKey() {
        const { session } = yield* prepared;
        yield* createLeaseTable;
        const token = yield* acquire("example", randomUUID(), 60_000);
        const directory = store(policy, check(token));
        const { key } = yield* directory.transact((tx) =>
          issue(tx, session, kind, false)
        );
        const look = directory.transact(
          (tx) => verify(tx, key, "verify"),
          "read"
        );
        // The first look after a write saves the directory once more.
        yield* look;
        const from = trips;
        const principal = yield* look;
        const waited = trips - from;
        console.log(`a check of a ${kind} key: ${waited} round trips`);
        assert.equal(principal.team, "blue");
        assert.ok(waited <= most, `${waited} round trips, at most ${most}`);
      }).pipe(Effect.provide(database))
    );
  }
);
