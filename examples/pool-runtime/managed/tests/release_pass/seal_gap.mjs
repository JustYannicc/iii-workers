// The made-up weeks end before the pool's own count begins. Close the quarters between, without any usage,
// so that the backup covers one unbroken history. Run from workers/pools with no pool running.
import assert from "node:assert/strict";
import { join } from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect } from "effect";

import { seal } from "../ledger/src/ingest.ts";
import { address } from "./src/setup/address.ts";

const quarter = 900_000;
const from = Number(process.env.PROOF_CUTOFF);
const to = Number(process.env.PROOF_FIRST);
assert(from % quarter === 0 && to % quarter === 0 && from < to);
const work = Effect.gen(function* () {
  for (let bucket = from; bucket < to; bucket += quarter) {
    assert.equal(
      (yield* seal({ bucket, poolSafe: false, teams: [] })).duplicate,
      false
    );
  }
});
const url = address(join(process.env.PROOF_INPUTS, "writer.dsn"));
await Effect.runPromise(
  work.pipe(Effect.provide(PgClient.layer({ url, maxConnections: 1 })))
);
console.log("GAP CLOSED");
