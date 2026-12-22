import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { ForecastAdditionLimit } from "health-contract/forecast-view";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { forecastLive } from "../src/capacity-forecast.ts";
import type { ReadForecast } from "../src/capacity-forecast.ts";
import { forecast } from "../src/contracts.ts";
import { WatchUnavailable } from "../src/failure.ts";
import { forecastTier } from "../src/forecast-size.ts";
import { readSlot } from "../src/read-slot.ts";

const fixture = (windows: number, caller = "gateway") => {
  const slot = readSlot();
  const work = { checks: 0, reads: 0 };
  const size = Effect.gen(function* check() {
    work.checks += 1;
    if (windows < 0) {
      return yield* new WatchUnavailable({ message: "Unreadable capture" });
    }
    return forecastTier(windows);
  });
  const read: ReadForecast<never> = ({ admittedThrough }) =>
    Effect.sync(() => {
      work.reads += 1;
      assert.equal(admittedThrough, forecastTier(windows)?.windows ?? null);
      return { asOf: null, enrolled: null, stages: [] };
    });
  const layer = serve(forecastLive(read, undefined, slot, size)).pipe(
    Layer.provideMerge(testLayer({ name: "watch", caller: { worker: caller } }))
  );
  const ask = (...teamSizes: number[]) =>
    call(forecast, { teamSizes }).pipe(Effect.provide(layer));
  return { ask, slot, work };
};

for (const [windows, allowed] of [
  [0, 20],
  [68, 20],
  [69, 8],
  [94, 8],
] as const) {
  test(`${windows} windows allow +${allowed} in total before competing for the slot`, async () => {
    const { ask, slot, work } = fixture(windows);
    const refused = await Effect.runPromise(
      slot.monitor(
        Effect.all([
          Effect.flip(ask(allowed + 1)),
          Effect.flip(ask(1, allowed)),
        ])
      )
    );
    for (const failure of refused) {
      assert.ok(failure instanceof ForecastAdditionLimit);
      assert.equal(failure.maxAdded, allowed);
    }
    assert.equal(work.reads, 0);
    const stages = await Effect.runPromise(ask(1, allowed - 1));
    const single = await Effect.runPromise(ask(allowed));
    assert.equal(stages.maxAdded, allowed);
    assert.equal(single.maxAdded, allowed);
  });
}

test("above 94 windows the existing per-stage limit still applies", async () => {
  const { ask } = fixture(95);
  const answer = await Effect.runPromise(ask(8, 1000));
  assert.equal(answer.maxAdded, 1000);
});

test("caller checks precede sizing and sizing failures never start a plan", async () => {
  const other = fixture(94, "harness");
  const refused = await Effect.runPromise(Effect.flip(other.ask(20)));
  assert.equal(refused._tag, "ForecastRefused");
  assert.deepEqual(other.work, { checks: 0, reads: 0 });
  const broken = fixture(-1);
  const failure = await Effect.runPromise(Effect.flip(broken.ask(20)));
  assert.equal(failure._tag, "ForecastUnavailable");
  assert.deepEqual(broken.work, { checks: 1, reads: 0 });
});
