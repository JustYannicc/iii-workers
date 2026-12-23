import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { ForecastView } from "health-contract/forecast-view";
import { forGaugeReader } from "health-contract/gauges";
import { test } from "vitest";

import { alerts } from "../src/alarms.ts";
import { published } from "../src/capacity-forecast.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { ProjectionInput, ProjectionProvider } from "../src/projection.ts";
import { makeReplay } from "../src/replay.ts";
import {
  minute,
  provider,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

const row = (at: number, used: number) => {
  const [route] = sample(at, used, 0).routes;
  assert.ok(route);
  return { at, routes: [{ ...route, windows: route.windows.slice(0, 1) }] };
};

const history = (burns: readonly number[], blocked: number) => {
  const now = start + burns.length * week;
  const readings = Array.from(
    { length: (burns.length * week) / minute + 1 },
    (_, i) => {
      const at = start + i * minute;
      const offset = ((at - start) % week) / minute;
      const burn = burns[Math.floor((at - start) / week)] ?? 0;
      return row(at, Math.max(0, Math.min(burn, offset - 60)));
    }
  );
  const counters = Array.from(
    { length: (burns.length * week) / (15 * minute) },
    (_, i) => {
      const bucket = start + i * 15 * minute;
      const offset = ((bucket - start) % week) / minute;
      const burn = burns[Math.floor((bucket - start) / week)] ?? 0;
      const served = Math.max(
        0,
        Math.min(offset + 15, 61 + burn) - Math.max(offset, 61)
      );
      return {
        bucket,
        provider,
        requests: served + Number(i === 0),
        failures: Number(i === 0),
        blocked: i === 0 ? blocked : 0,
        throttles: 0,
      };
    }
  );
  const prices = training.policy.prices.map((price) => ({
    ...price,
    priceAsOf: now,
  }));
  return {
    ...training,
    now,
    counters,
    history: readings,
    policy: { ...training.policy, prices },
  };
};

const read = (burns: readonly number[], blocked: number, reserve = 0.2) => {
  const data = history(burns, blocked);
  data.policy.reserve = reserve;
  const { request, verify } = prepareCapacity(data, [8], false, true);
  const projection = projectCapacity(request, verify, "exhausted");
  const page = Effect.runSync(published(projection, true));
  assert.ok(Schema.is(ForecastView)(page));
  const gauges = gaugeView(prepareCapacity(data, [], true));
  const [dial] = gauges.providers;
  assert.ok(dial && "sparePercent" in dial);
  const breach = growthBreach(request, provider, verify)?.breach;
  return { dial, breach, page, gauges };
};

test("a refused week bounds the dial and expansion without assuming sustained growth", () => {
  const measured = [10, 20, 30, 40];
  const partial = read(measured, 1);
  const failed = read(measured, 0);
  const more = read([21, 20, 30, 40], 0);
  // The first 11 extra units break the growth streak. A bound including
  // the 10-unit uplift would incorrectly claim at most 50% spare.
  assert.equal(failed.dial.sparePercent, 50);
  assert.equal(more.dial.sparePercent, 60);
  assert.equal(partial.dial.upperBound, true);
  assert.equal(partial.dial.sparePercent, 60);
  assert.equal(partial.breach, false);
  const [current, expansion] = partial.page.stages;
  assert.equal(current?.providers[0]?.quality, "review");
  assert.equal(current.providers[0]?.minimumAccounts, 1);
  // 40 / 4 = 10 units per person. 12 people need 120, with 80 usable per account.
  const needed = Math.ceil(((40 / 4) * 12) / 80);
  assert.equal(expansion?.providers[0]?.minimumAccounts, needed);
  assert.equal(expansion?.providers[0]?.required, null);
  assert.equal(expansion?.annualUsd, null);
  assert.equal(expansion?.providers[0]?.demand, null);
  assert.equal(failed.page.stages[1]?.providers[0]?.required, 2);
  assert.deepEqual(forGaugeReader(partial.gauges, {}).providers, [
    { provider, state: "unavailable", observedAt: partial.dial.observedAt },
  ]);
  assert.deepEqual(
    forGaugeReader(partial.gauges, { bounds: true, subscriptions: true }),
    partial.gauges
  );
  // The only refusal leaves the four-week window. The growth uplift
  // returns but does not on its own establish a reserve breach.
  const aged = read([...measured, 50], 1);
  assert.equal(aged.dial.upperBound, undefined);
  assert.equal(aged.dial.sparePercent, 40);
  assert.equal(aged.breach, false);
});

test("the same four clean weeks raise the same growth warning after a refusal ages out", () => {
  // The 70-unit peak fits a 25% reserve, but the projected 80 does not.
  const weeks = [5, 20, 30, 40, 70];
  const clean = read(weeks, 0, 0.25);
  const aged = read(weeks, 1, 0.25);
  assert.equal(clean.breach, true);
  assert.equal(aged.breach, clean.breach);
  assert.deepEqual(aged.dial, clean.dial);
  assert.deepEqual(aged.page, clean.page);
});

const scenario = (
  burns: readonly number[],
  blocked: boolean,
  enrolled: number,
  reserve: number,
  price: number | null = 5
) => {
  const source: ProjectionProvider = {
    provider,
    healthy: 1,
    paid: 1,
    weeklyCapacityPerAccount: 100,
    monthlyUsdPerAccount: price,
    fixedMonthlyUsd: price === null ? null : 0,
    sharedCapacity: false,
    unknownLimit: false,
    stale: false,
    resetsAmbiguous: false,
    blockedWorkUnquantified: blocked,
    minimumTemplate: { account: "slot" },
    periods: burns.map((burn) => ({
      burn,
      enrolled: 4,
      personWeeks: 4,
      complete: true,
      peaks: [],
    })),
  };
  const request: ProjectionInput = {
    providers: [source],
    enrolled,
    teamSizes: [8],
    reserve,
    asOf: start,
    otherMonthlyUsd: 0,
  };
  const verify = makeReplay(
    source,
    [row(start, 0), row(start + minute, 1)],
    () => 4,
    "slot"
  );
  assert.ok(verify);
  const projection = projectCapacity(request, verify, "exhausted");
  const [dial] = gaugeView({
    request,
    verify,
    inventoryNow: row(start, 0),
    now: start,
  }).providers;
  assert.ok(dial && "sparePercent" in dial);
  return { dial, projection, request, verify };
};

test("adding work in any subset of weeks cannot beat the bounds", () => {
  let seed = 734;
  const draw = (n: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % n;
  };
  let compared = 0;
  for (let i = 0; i < 128; i += 1) {
    const burns = Array.from({ length: 4 }, () => draw(91));
    const enrolled = 3 + draw(10);
    const reserve = draw(45) / 100;
    const extra = burns.map(
      (n, j) => n + (Math.floor(i / 2 ** j) % 2 === 1 ? draw(101 - n) : 0)
    );
    const bound = scenario(burns, true, enrolled, reserve);
    const full = scenario(extra, false, enrolled, reserve);
    assert.equal(bound.dial.upperBound, true);
    assert.ok(bound.dial.sparePercent >= full.dial.sparePercent);
    assert.ok(bound.dial.additionalAtZero <= full.dial.additionalAtZero);
    assert.ok(bound.dial.additional <= full.dial.additional);
    for (const [index, stage] of bound.projection.stages.entries()) {
      const minimum = stage.providers[0]?.minimumAccounts;
      const exact = full.projection.stages[index]?.providers[0]?.required;
      assert.ok(exact !== null && exact !== undefined);
      if (minimum !== undefined) {
        assert.ok(minimum <= exact);
        compared += 1;
      }
    }
  }
  assert.ok(compared > 50);
});

test("only a proven shortfall can raise a reserve warning with refused work", () => {
  for (const enrolled of [4, 12]) {
    const { request, verify, dial } = scenario(
      [40, 40, 40, 40],
      true,
      enrolled,
      0.2
    );
    assert.equal(dial.additionalAtZero, enrolled === 12 ? 1 : 0);
    const breach = growthBreach(request, provider, verify)?.breach;
    assert.equal(breach, enrolled === 12);
    const signals = alerts({
      status: {
        asOf: start,
        incidents: [],
        providers: [
          {
            provider,
            paid: 1,
            healthy: 1,
            state: "healthy",
            unit: "tokens",
            deficit: 0,
            exhaustionAt: null,
            nextResetAt: null,
          },
        ],
      },
      projection: projectCapacity(request, verify),
      breaches: new Set(breach ? [provider] : []),
      failures: null,
      annualLimit: null,
      missing: false,
    });
    assert.deepEqual(
      signals.map((s) => s.kind),
      enrolled === 12 ? ["reserve"] : []
    );
    assert.doesNotMatch(JSON.stringify(signals), /refused|blocked|USD/u);
  }
});

const outcome = (price: number | null) => {
  const { request, verify, dial, projection } = scenario(
    [40, 40, 40, 40],
    true,
    12,
    0.2,
    price
  );
  return {
    dial,
    minimum: projection.stages[0]?.providers[0]?.minimumAccounts,
    breach: growthBreach(request, provider, verify)?.breach,
  };
};

test("an unknown price leaves the bound and its warning in place", () => {
  const known = outcome(5);
  assert.equal(known.minimum, 2);
  assert.equal(known.breach, true);
  assert.deepEqual(outcome(null), known);
});

test("a gap or a dip below three cannot release a refused-work bound", () => {
  const data = history([50, 50], 1);
  const dip = {
    since: start,
    intervals: [
      { team: "team", from: start, to: start + 1, enrolled: 4 },
      { team: "team", from: start + 1, to: start + 2, enrolled: 2 },
      { team: "team", from: start + 2, to: null, enrolled: 4 },
    ],
  };
  const small = {
    since: start,
    intervals: [
      { team: "team", from: start, to: data.now, enrolled: 4 },
      { team: "team", from: data.now, to: null, enrolled: 2 },
    ],
  };
  for (const evidence of [
    { ...data, roster: dip },
    { ...data, roster: small },
    { ...data, counters: data.counters.slice(1) },
  ]) {
    const prepared = prepareCapacity(evidence, [100], false, true);
    const { request, verify } = prepared;
    const forecast = projectCapacity(request, verify, "only");
    assert.equal(forecast.stages[1]?.providers[0]?.minimumAccounts, undefined);
    assert.equal(growthBreach(request, provider, verify)?.breach, false);
    const [gauge] = gaugeView(prepareCapacity(evidence, [], true)).providers;
    assert.ok(gauge && !("sparePercent" in gauge));
  }
});
