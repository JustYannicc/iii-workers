// Require Watch’s page and the packaged status command to use the same minute.
import assert from "node:assert/strict";

import { PgClient } from "@effect/sql-pg";
import { Effect } from "effect";

import { aliases } from "../watch/src/aliases.ts";
import { compactCapture } from "../watch/src/capture-format.ts";
import { readings } from "../watch/src/collector.ts";
import { pageStatus } from "../watch/src/page-status.ts";
import { readPageStatus } from "../watch/src/queries.ts";
import { address } from "./src/setup/address.ts";

const at = Number(process.env.PROOF_AT);
assert(Number.isSafeInteger(at));
assert(["yes", "no"].includes(process.env.PROOF_HELD));
const held = process.env.PROOF_HELD === "yes";
const inspect = Effect.gen(function* () {
  const names = yield* aliases;
  const history = yield* readings(at, at);
  assert.equal(history.length, 1);
  const [sample] = history;
  assert(compactCapture(sample));
  assert.equal(sample.at, at);
  assert.equal(sample.regular, true);
  assert(!sample.unavailable);
  const expected = new Set(
    ["a1", "a2"].map((slot) => names.account("codex", slot))
  );
  const pageInput = yield* readPageStatus();
  assert.equal(pageInput.history.at(-1)?.at, at);
  const page = pageStatus(pageInput);
  assert.equal(page.providers.length, 1);
  const [provider] = page.providers;
  assert.equal(provider.provider, "codex");
  assert.equal(provider.paid, 2);
  assert.equal(provider.healthy, held ? 1 : 2);
  const fresh = (time) => time <= at && at - time < 120_000;
  for (const route of sample.routes) {
    assert(expected.delete(route.account));
    assert.equal(route.provider, "codex");
    assert.equal(route.model, "gpt-5");
    assert(fresh(route.observedAt) && !route.unavailable);
    if (held && route.account === names.account("codex", "a2")) {
      assert.equal(route.hold?.kind, "needs_reconciliation");
      assert.match(route.hold.occurrence, /^[0-9a-f]{64}$/u);
      assert(!JSON.stringify(page).includes(route.hold.occurrence));
      assert.equal(route.healthy, false);
      assert.equal(route.connected, false);
      assert.equal(route.windows.length, 0);
      continue;
    }
    assert(!route.hold && route.healthy && route.connected);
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
