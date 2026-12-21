// Read only the minute the packaged status command reported.
import assert from "node:assert/strict";

import { PgClient } from "@effect/sql-pg";
import { Effect } from "effect";

import { aliases } from "../watch/src/aliases.ts";
import { readings } from "../watch/src/collector.ts";
import { address } from "./src/setup/address.ts";

const at = Number(process.env.PROOF_AT);
assert(Number.isSafeInteger(at));
const inspect = Effect.gen(function* () {
  const names = yield* aliases;
  const history = yield* readings(at, at);
  assert.equal(history.length, 1);
  const [sample] = history;
  assert.equal(sample.at, at);
  assert.equal(sample.regular, true);
  assert(!sample.unavailable);
  const expected = new Set(
    ["a1", "a2"].map((slot) => names.account("codex", slot))
  );
  const fresh = (time) => time <= at && at - time < 120_000;
  for (const route of sample.routes) {
    assert(expected.delete(route.account));
    assert.equal(route.provider, "codex");
    assert.equal(route.model, "gpt-5");
    assert(route.healthy && route.connected && !route.unavailable);
    assert(fresh(route.observedAt));
    assert.deepEqual(
      route.windows.map((w) => w.periodMs).sort((a, b) => a - b),
      [18_000_000, 604_800_000]
    );
    for (const window of route.windows) {
      assert(fresh(window.observedAt) && window.resetAt > at);
    }
  }
  assert.equal(expected.size, 0);
});
await Effect.runPromise(
  inspect.pipe(
    Effect.provide(
      PgClient.layer({
        url: address(process.env.PROOF_DSN_FILE),
        maxConnections: 1,
        connectTimeout: "3 seconds",
        startupParameters: { statement_timeout: "3000" },
      })
    )
  )
);
console.log("Both routes verified");
