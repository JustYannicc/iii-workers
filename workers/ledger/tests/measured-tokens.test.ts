import assert from "node:assert/strict";

import { test } from "vitest";

import type { Priced } from "../src/aggregate.ts";
import { compact } from "../src/cells.ts";
import type { Turn } from "../src/contracts.ts";
import { hourlyRows } from "../src/hourly-cells.ts";

const attempt = (changes: Partial<Turn>): Priced => ({
  turn: {
    team: "blue",
    model: "small",
    provider: "example",
    bucket: 0,
    input: 7,
    output: 2,
    cacheRead: 2,
    cacheWrite: 1,
    final: true,
    status: "ok",
    latencyMs: null,
    waitMs: null,
    generationMs: null,
    peakStreams: null,
    actualUsd: null,
    ...changes,
  },
  cost: null,
  estimate: null,
  stale: false,
});

test("each new cell carries its own measured sum, including retries and unknown-only cells", () => {
  const rows = [
    attempt({ output: null }),
    attempt({ provider: "other", input: null }),
    attempt({ model: "large", final: false }),
    attempt({ team: "green", input: 10 }),
    attempt({}),
    attempt({ input: null }),
  ];
  assert.deepEqual(compact([]), []);
  const cells = compact(rows);
  assert.deepEqual(
    cells.map((c) => c.measuredTokens),
    [9, 0, 9, 12]
  );
  assert.deepEqual(
    compact(rows.toReversed())
      .map((c) => c.measuredTokens)
      .toSorted((a, b) => a - b),
    [0, 9, 9, 12]
  );
  assert.ok(cells.every((c) => Object.hasOwn(c, "measuredTokens")));
  const row = {
    bucket: 0,
    certificate: { bucket: 0, poolSafe: false, teams: [] },
    cells,
  };
  assert.deepEqual(hourlyRows(0, [row]), [row]);
});
