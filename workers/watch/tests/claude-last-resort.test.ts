import assert from "node:assert/strict";

import { test } from "vitest";

import { replayClaude } from "../src/claude-replay.ts";
import { minute, minutes, route, start } from "./claude-data.ts";

const trial = {
  accountCount: 1,
  headcount: 1,
  reserve: 0,
  sharedCapacity: false,
  provider: "claude",
  weeklyDemand: 4,
  peaks: [],
};

// The first request that could need last resort already fails the
// ordinary replay. Extra traffic after that cannot rescue a sizing trial.
test.each([0, 9999, 10_000])(
  "an Opus week with %i points spent still bounds Sonnet replay",
  (spent) => {
    const usage = minutes(2, (at, i) =>
      ["claude-opus-4-6", "claude-sonnet-4-6"].map((m) =>
        route(at, [8 * i, 4 * i, spent, 3 * i, 0, 0], "a", m, start - minute)
      )
    );
    assert.ok(!("reason" in usage));
    assert.equal(
      replayClaude(usage.steps, trial, 0)?.at,
      spent === 10_000 ? start + minute : undefined
    );
  }
);

const replay = (includeExhausted: boolean, count: number) => {
  const usage = minutes(count, (at, i) =>
    ["claude-opus-4-6", "claude-sonnet-4-6"].flatMap((model) => {
      const positive = route(
        at,
        [100 * i, 40 * i, 0, 30 * i, 0, 0],
        "b",
        model,
        start - minute
      );
      return includeExhausted
        ? [
            route(at, [0, 0, 10_000, 0, 0, 0], "a", model, start - minute),
            positive,
          ]
        : [positive];
    })
  );
  assert.ok(!("reason" in usage));
  return replayClaude(
    usage.steps,
    {
      ...trial,
      accountCount: includeExhausted ? 2 : 1,
      reserve: 0.95,
    },
    includeExhausted ? 1 : 0
  );
};

test("an exhausted account adds no capacity to a fully served replay or its first refusal", () => {
  for (let count = 2; count <= 7; count += 1) {
    const baseline = replay(false, count);
    assert.deepEqual(replay(true, count), baseline);
    assert.equal(baseline?.at, count === 7 ? start + 6 * minute : undefined);
  }
});
