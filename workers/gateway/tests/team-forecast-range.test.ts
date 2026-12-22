import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { ForecastAdditionLimit } from "health-contract/forecast-view";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { forecastLive } from "../../watch/src/capacity-forecast.ts";
import { forecastTier } from "../../watch/src/forecast-size.ts";
import type { ForecastTier } from "../../watch/src/forecast-size.ts";
import { readSlot } from "../../watch/src/read-slot.ts";
import { teamForecastLive } from "../src/team/panel-forecast.ts";
import { teamForecast } from "../src/team/panels-contract.ts";
import { configured } from "./team-world.ts";

const dashboard = (windows: number, tiers?: readonly ForecastTier[]) => {
  const slot = readSlot();
  const reads: number[][] = [];
  const modes: (string | undefined)[] = [];
  const tier = forecastTier(windows, tiers);
  const size = Effect.succeed(tier);
  const watch = forecastLive(
    ({ teamSizes, admittedThrough, minimumMode }) =>
      Effect.sync(() => {
        assert.equal(admittedThrough, tier?.windows ?? null);
        reads.push([...teamSizes]);
        modes.push(minimumMode);
        return { asOf: null, enrolled: null, stages: [] };
      }),
    undefined,
    slot,
    size
  );
  const layer = serve(teamForecastLive, watch).pipe(
    Layer.provide(configured),
    Layer.provideMerge(
      testLayer({ name: "gateway", caller: { worker: "browser:console-1" } })
    )
  );
  const ask = (
    teamSizes: readonly number[],
    singleAddition = false,
    minimumAccounts = false
  ) =>
    call(teamForecast, {
      teamSizes,
      ...(minimumAccounts && { minimumAccounts: true as const }),
      ...(singleAddition && { singleAddition: true as const }),
    }).pipe(Effect.provide(layer));
  return { ask, reads, slot, modes };
};

for (const [windows, prior, single] of [
  [68, 20, 50],
  [69, 8, 35],
  [94, 8, 35],
] as const) {
  test(`at ${windows} windows the displayed limit is accepted and the next size is refused before the slot`, async () => {
    const { ask, reads, slot } = dashboard(windows);
    const current = await Effect.runPromise(ask([], true));
    assert.equal(current.maxAdded, single);
    const limit = await Effect.runPromise(ask([single], true));
    assert.equal(limit.maxAdded, single);
    const refusal = await Effect.runPromise(
      slot.monitor(Effect.flip(ask([single + 1], true)))
    );
    assert.ok(refusal instanceof ForecastAdditionLimit);
    assert.equal(refusal.maxAdded, single);
    assert.deepEqual(reads, [[], [single]]);
  });

  test(`at ${windows} windows the page can ask beyond the exact range without extending replay`, async () => {
    const { ask, modes, slot } = dashboard(windows);
    const answers = await Effect.runPromise(
      Effect.all([
        ask([]),
        ask([], true),
        ask([], true, true),
        ask([single], true, true),
        ask([single + 1], true, true),
        ask([1000], true, true),
      ])
    );
    assert.deepEqual(modes, [
      undefined,
      undefined,
      "exhausted",
      "exhausted",
      "only",
      "only",
    ]);
    assert.deepEqual(
      answers.map((a) => a.maxAdded),
      [prior, single, single, single, single, single]
    );
    assert.deepEqual(
      answers.map((a) => a.maxWithMinimum),
      [undefined, undefined, 1000, 1000, 1000, 1000]
    );
    const refused = await Effect.runPromise(
      Effect.flip(ask([1, prior], true, true))
    );
    assert.ok(refused instanceof ForecastAdditionLimit);
    assert.equal(refused.maxAdded, prior);
    const busy = await Effect.runPromise(
      slot.monitor(Effect.flip(ask([1000], true, true)))
    );
    assert.equal(busy._tag, "ForecastRetry");
    assert.equal(modes.length, 6);
  });

  test(`at ${windows} windows old clients and cumulative requests keep the old wire limit`, async () => {
    const { ask, reads } = dashboard(windows);
    const answers = await Effect.runPromise(
      Effect.all([
        ask([]),
        ask([prior]),
        ask([1, prior - 1]),
        ask([1, prior - 1], true),
      ])
    );
    for (const legacy of answers) {
      assert.equal(legacy.maxAdded, prior);
    }
    const refusals = await Effect.runPromise(
      Effect.all([
        Effect.flip(ask([prior + 1])),
        Effect.flip(ask([1, prior], true)),
      ])
    );
    for (const refusal of refusals) {
      assert.ok(refusal instanceof ForecastAdditionLimit);
      assert.equal(refusal.maxAdded, prior);
    }
    assert.deepEqual(reads, [[], [prior], [1, prior - 1], [1, prior - 1]]);
  });
}

const equalCumulative = [
  { windows: 68, cumulative: 8, single: 50 },
  { windows: 94, cumulative: 8, single: 35 },
] as const;
for (const { windows, single } of equalCumulative) {
  test(`equal cumulative limits preserve +${single} at ${windows} windows`, async () => {
    const { ask } = dashboard(windows, equalCumulative);
    const answer = await Effect.runPromise(ask([single], true));
    assert.equal(answer.maxAdded, single);
    const refusal = await Effect.runPromise(
      Effect.flip(ask([single + 1], true))
    );
    assert.ok(refusal instanceof ForecastAdditionLimit);
    assert.equal(refusal.maxAdded, single);
    const legacy = await Effect.runPromise(ask([]));
    assert.equal(legacy.maxAdded, 8);
  });
}

test("the single-addition request leaves the untimed tier unchanged", async () => {
  const { ask } = dashboard(95);
  const result = await Effect.runPromise(ask([1000], true));
  assert.equal(result.maxAdded, 1000);
});
