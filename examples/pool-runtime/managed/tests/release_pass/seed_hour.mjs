// Evaluated from workers/pools, like seed_weeks.mjs, while the pool runs. Its own
// readings go on from here with the same dates and balances.
import assert from "node:assert/strict";
import { join } from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { capture } from "../watch/src/collector.ts";
import { address } from "./src/setup/address.ts";

const minute = 60_000;
const first = Number(process.env.PROOF_FIRST);
const resets = {
  primary: Number(process.env.PROOF_SHORT),
  secondary: Number(process.env.PROOF_WEEK),
};
const slots = ["a1", "a2"];
const models = ["gpt-5", "gpt-5-codex", "gpt-5-mini"];

const window = (account, name, periodMs, observedAt, remaining) => ({
  bucket: `proof-${account}-${name}`,
  cadence: "fixed",
  kind: "quota",
  unit: "basis_points",
  limit: 10_000,
  remaining,
  shared: false,
  observedAt,
  periodMs,
  resetAt: resets[name],
});
// A request that ended after the answer. The next answer covers it.
const booked = (account, settledAt) =>
  ["primary", "secondary"].map((name) => ({
    amount: 100,
    bucket: `proof-${account}-${name}`,
    metered: false,
    provider: "codex",
    resetAt: 0,
    settledAt,
    unit: "basis_points",
  }));

const hour = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  let count = 0;
  for (let ago = 61; ago > 0; ago -= 1) {
    const at = first - ago * minute;
    const observedAt = at - 30_000;
    // One percent of the week each quarter of an hour, down to ten.
    const left = 1000 + 100 * Math.min(4, Math.floor((ago + 14) / 15));
    const routes = slots.flatMap((account) =>
      models.map((model) => ({
        account,
        model,
        aliases: [],
        provider: "codex",
        billing: "quota",
        restriction: null,
        maxStreams: 2,
        connected: true,
        healthy: true,
        observedAt,
        windows: [
          window(account, "primary", 300 * minute, observedAt, 7000),
          window(account, "secondary", 10_080 * minute, observedAt, left),
        ],
      }))
    );
    const capabilities = slots.map((account) => ({
      provider: "codex",
      account,
      status: "connected",
      observedAt,
    }));
    const charges = ago % 5 === 2 ? booked(slots[ago % 2], at - 5000) : [];
    const then = Object.create(clock, {
      currentTimeMillis: { value: Effect.succeed(at) },
      currentTimeMillisUnsafe: { value: () => at },
    });
    yield* capture(
      routes,
      { charges, streams: [] },
      capabilities,
      "regular"
    ).pipe(Effect.provideService(Clock.Clock, then));
    count += 1;
  }
  return count;
});
const count = await Effect.runPromise(
  SqlClient.SqlClient.use((sql) => sql.withTransaction(hour)).pipe(
    Effect.provide(
      PgClient.layer({
        url: address(join(process.env.PROOF_INPUTS, "sampler.dsn")),
        maxConnections: 1,
      })
    )
  )
);
assert.equal(count, 61);
console.log(`SEEDED ${count}`);
