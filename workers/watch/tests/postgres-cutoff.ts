import assert from "node:assert/strict";

import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";

import { aliases } from "../src/aliases.ts";
import { savePolicy } from "../src/policy.ts";
import { plan } from "../src/queries.ts";
import { ranks } from "../src/reading-order.ts";
import type { Reading } from "../src/readings.ts";
import {
  day,
  duplicate,
  from,
  minute,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

// Move both quota cycles one minute past the local week boundary.
const offset = (at: number, used: number, requests = 0) => {
  const row = sample(at, used, used);
  return {
    ...row,
    routes: row.routes.map((r) => ({
      ...r,
      windows: [
        ...r.windows.map((w) => {
          const period = w.bucket === "weekly" ? week : day;
          const next = at - ((at - start) % period) + minute;
          return { ...w, resetAt: next > at ? next : next + period };
        }),
        {
          bucket: "rpm",
          cadence: "fixed" as const,
          periodMs: minute,
          resetAt: at - ((at - start) % minute) + minute,
          limit: 100,
          remaining: 100 - requests,
          kind: "rate" as const,
          unit: "requests",
          observedAt: at,
          reserved: 0,
          shared: false,
        },
      ],
    })),
  };
};

export const verifyCutoff = Effect.scoped(
  Effect.gen(function* checkCutoff() {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* aliases;
    const clock = yield* TestClock.make();
    yield* clock.setTime(from + 1);
    yield* savePolicy(training.policy);
    yield* sql`INSERT INTO ledger_intervals(bucket,certificate,cells)
 SELECT t,jsonb_build_object('bucket',t,'poolSafe',false,'teams','[]'::jsonb),'[]'::jsonb
 FROM generate_series(${start}::bigint,${from - 900_000}::bigint,900000) t
 ON CONFLICT (bucket) DO NOTHING`;
    const insert = (rows: readonly Reading[]) =>
      Effect.gen(function* writeSamples() {
        const batch = [];
        for (const row of rows) {
          const routes = row.routes.map((r) => ({
            ...r,
            account: names.account(r.provider, r.account),
            windows: r.windows.map((w) => ({
              ...w,
              bucket: names.bucket(r.provider, w.bucket),
            })),
          }));
          const payload = JSON.stringify({ ...row, routes });
          batch.push({
            at: row.at,
            payload,
            proof: names.order.seal(row.at, payload, ranks(row.routes)),
          });
          if (batch.length === 500 || row === rows.at(-1)) {
            yield* sql`INSERT INTO watch_readings(at_ms,payload,proof)
       SELECT (s->>'at')::bigint,s->>'payload',s->>'proof'
       FROM jsonb_array_elements(${JSON.stringify(batch)}::jsonb) s`;
            batch.length = 0;
          }
        }
      });
    const check = (...rows: Reading[]) =>
      Effect.gen(function* project() {
        yield* sql`DELETE FROM watch_readings WHERE at_ms >= ${from - minute}`;
        yield* insert(rows);
        return yield* plan({ teamSizes: [4] }).pipe(
          Effect.provideService(Clock.Clock, clock)
        );
      });
    const idle = training.history.filter((r) => r.at < from - minute);
    yield* sql`DELETE FROM watch_readings`;
    yield* insert(idle.map((row) => sample(row.at, 0, 0)));
    const opening = sample(from, 0, 0);
    const close = sample(from - minute, 0, 0);
    const base = yield* check(close, opening);
    assert.equal(base.projection.stages[1]?.providers[0]?.required, 1);
    assert.deepEqual(yield* check(close, sample(from, 25, 25)), base);
    const earlier = yield* check(close, sample(from - 1, 25, 25), opening);
    assert.equal(earlier.projection.stages[1]?.providers[0]?.peakGap, 10);
    assert.equal(earlier.projection.stages[1]?.providers[0]?.required, 2);
    const aged = {
      ...close,
      routes: close.routes.map((r) => ({
        ...r,
        windows: r.windows.map((w) => ({
          ...w,
          observedAt: from - 2 * minute,
        })),
      })),
    };
    // Fresh balances still need the expected fixed reset schedule.
    const moved = {
      ...opening,
      routes: opening.routes.map((r) => ({
        ...r,
        windows: r.windows.map((w) =>
          w.bucket === "weekly" ? { ...w, resetAt: from + week - minute } : w
        ),
      })),
    };
    for (const rows of [
      [opening],
      [aged, opening],
      [close, moved],
      [close, moved, sample(from + 1, 0, 0)],
    ]) {
      const { projection } = yield* check(...rows);
      assert.equal(projection.stages[0]?.providers[0]?.quality, "learning");
      assert.equal(projection.stages[0]?.providers[0]?.required, null);
    }
    const added = duplicate(opening);
    const purchase = yield* check(close, added);
    assert.equal(purchase.projection.stages[0]?.providers[0]?.required, 2);
    const changed = {
      ...added,
      routes: added.routes.map((route) =>
        route.account === "added" ? { ...route, model: "other" } : route
      ),
    };
    const mismatch = yield* check(close, changed);
    assert.equal(mismatch.projection.stages[0]?.providers[0]?.required, null);

    yield* sql`DELETE FROM watch_readings`;
    yield* insert(idle.map((row) => offset(row.at, 0)));
    // A rate debit need not coincide with a token debit. Neither new
    // charge has to be replayable to size the prior weeks.
    for (const at of [from, from + 1]) {
      const neutral = yield* check(offset(from - minute, 0), offset(at, 0));
      assert.deepEqual(
        yield* check(offset(from - minute, 0), offset(at, 0, 1)),
        neutral
      );
      const { projection, breaches } = yield* check(
        offset(from - minute, 0),
        offset(at, 25)
      );
      const next = projection.stages[1]?.providers[0];
      assert.ok(next);
      assert.equal(next.quality, "ready");
      assert.equal(next.baseline, 0);
      assert.equal(next.peakGap, 0);
      assert.equal(next.required, 1);
      assert.equal(breaches.size, 0);
    }
    // Two minute refills can occur between adjacent fresh captures.
    yield* clock.setTime(from + minute);
    const later = yield* check(
      offset(from - minute, 0),
      offset(from - 1, 0),
      offset(from + minute, 0)
    );
    const [, proposed] = later.projection.stages;
    assert.ok(proposed);
    const [row] = proposed.providers;
    assert.ok(row);
    assert.equal(row.quality, "ready");
    assert.equal(row.required, 1);
  })
);
