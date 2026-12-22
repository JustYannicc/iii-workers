import assert from "node:assert/strict";

import { test } from "vitest";

import { planningPressure } from "../src/planning-pressure.ts";

const minute = 60_000;
const size =
  "At this pool size, gauges and forecasts may time out. Run the timing check in Watch's guide on this machine.";
const slow = (seconds: number) =>
  `Planning this pool took ${seconds} s of Watch’s 25 s budget on this machine. Gauges and forecasts may time out. Give Watch more CPU or reduce the number of accounts.`;

const fixture = () => {
  const pressure = planningPressure();
  const sample = (i: number, windows = 68, capture = i, storage = false) => {
    const now = i * minute + 15_000;
    pressure.begin(now);
    pressure.inventory(now, {
      capture: capture * minute,
      windows,
      complete: true,
      storage,
    });
    return (elapsed: number, ready = true, deadline = false) => {
      pressure.record(now, { elapsed, ready, deadline });
      return pressure.warning(now);
    };
  };
  return { pressure, sample };
};

test("two slow plans in three minutes, then three consecutive ready minutes below half", () => {
  const { sample } = fixture();
  assert.equal(sample(0)(14_999), undefined);
  assert.equal(sample(1)(15_000), undefined);
  assert.equal(sample(2)(12_500), undefined);
  assert.equal(sample(3)(17_499), slow(17));
  assert.equal(sample(4)(12_499), slow(17));
  assert.equal(sample(5)(12_500), slow(17));
  assert.match(sample(6)(12_499) ?? "", /confirm recovery/u);
  assert.notEqual(sample(7)(12_499), undefined);
  assert.equal(sample(8)(12_499), undefined);
});

test("a single severe plan or outer deadline warns immediately, an inner timeout does not imply 25 seconds", () => {
  const { sample } = fixture();
  assert.equal(sample(0)(14_000, false), undefined);
  assert.equal(sample(1)(17_500), slow(18));
  assert.equal(
    sample(2)(25_010, false, true),
    "Planning this pool hit Watch’s 25 s limit on this machine. Give Watch more CPU or reduce the number of accounts."
  );
});

test("skips, gaps, repeated captures, old completions and learning cannot confirm recovery", () => {
  const { pressure, sample } = fixture();
  sample(0)(15_000);
  assert.equal(sample(1, 68, 0)(15_000), undefined);
  assert.equal(sample(3)(15_000), undefined);
  sample(4)(18_000);
  sample(5)(9000);
  const held = sample(6);
  pressure.begin(7 * minute + 15_000);
  held(9000);
  sample(8)(9000);
  sample(9)(9000, false);
  sample(10)(9000);
  sample(11, 68, 10)(9000);
  sample(12)(9000);
  assert.notEqual(sample(13)(9000), undefined);
  assert.equal(sample(14)(9000), undefined);
  sample(15)(19_000);
  pressure.off(15 * minute + 15_000);
  assert.equal(pressure.warning(15 * minute + 15_000), undefined);
});

test("qualified sizes stay quiet, fast oversized pools earn only their observed size", () => {
  const { sample } = fixture();
  for (const [i, ms] of [12_547, 13_328, 13_328].entries()) {
    assert.equal(sample(i, 94)(ms), undefined);
  }
  assert.equal(sample(3, 95)(12_499), size);
  assert.equal(sample(4, 108)(14_594), size);
  assert.equal(sample(5, 108)(14_594), size);
  assert.equal(sample(6, 108)(12_500), size);
  assert.equal(sample(7, 108)(10_094), size);
  assert.equal(sample(8, 108)(10_094), size);
  assert.equal(sample(9, 108)(10_094), undefined);
  assert.equal(sample(10, 108)(14_594), undefined);
  assert.equal(fixture().sample(11, 108)(10_094), size);
  assert.equal(
    sample(11, 109, 11, true)(9000),
    `${size} At this size, the pool’s history may stop fitting in Watch. Reduce accounts or quota windows.`
  );
  sample(12, 109, 12, true)(9000);
  assert.equal(
    sample(13, 109, 13, true)(9000),
    "At this size, the pool’s history may stop fitting in Watch. Reduce accounts or quota windows."
  );
});

test("alternating across the forecast boundary cannot switch advice on and off", () => {
  const { sample } = fixture();
  for (const [i, windows] of [95, 94, 95, 94, 95, 94].entries()) {
    assert.equal(sample(i, windows)(9000), size);
  }
  assert.equal(sample(6, 94)(9000, false), size);
  assert.equal(sample(7, 94)(13_000), size);
  assert.equal(sample(8, 94)(13_000), size);
  assert.equal(sample(9, 94)(13_000), undefined);
});

test("the pre-plan heartbeat keeps the triggering time through the third recovery read", () => {
  const { sample, pressure } = fixture();
  sample(0)(18_627);
  sample(1)(7406);
  sample(2)(7354);
  const finish = sample(3);
  assert.equal(pressure.warning(3 * minute + 15_000), slow(19));
  assert.equal(finish(7174), undefined);
});
