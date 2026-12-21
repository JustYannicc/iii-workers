import assert from "node:assert/strict";

import { test } from "vitest";

import { empty } from "../src/aggregate.ts";
import type { Summary } from "../src/aggregate.ts";
import { quarter } from "../src/contracts.ts";
import { hourlyRows } from "../src/hourly-cells.ts";

const from = Date.UTC(2026, 0, 14, 23);
const hour = 4 * quarter;

// Stored cells are untrusted, so a test may set any summary field to anything
// its type allows, or leave it out.
type Loose = { readonly [K in keyof Summary]?: Summary[K] | undefined };
interface StoredCell {
  readonly team: string;
  readonly provider: string;
  readonly model: string;
  readonly summary: Loose;
}
type Cells = readonly StoredCell[] | string;

// One attempt with consistent tokens, timing and prices: 0.0008 paid against
// 0.001 all fresh, saving 0.0002 with half the input cached.
const summary = (changes: Loose = {}): Loose => ({
  ...empty(),
  attempts: 1,
  requests: 1,
  input: 100,
  cacheRead: 40,
  cacheWrite: 10,
  output: 20,
  actualUsd: null,
  estimatedUsd: 0.0008,
  allFreshUsd: 0.001,
  cacheSavingsUsd: 0.0002,
  peakStreams: 1,
  generationMs: 1000,
  ...changes,
});
const cell = (changes: Loose = {}, model = "small"): StoredCell => ({
  team: "example",
  provider: "one",
  model,
  summary: summary(changes),
});
const row = (bucket: number, cells: Cells) => ({
  bucket,
  certificate: { bucket, poolSafe: false, teams: [] },
  cells,
});
// An hour of four quarters; the first carries the given cells.
const hourOf = (start: number, cells: Cells) =>
  Array.from({ length: 4 }, (_, i) =>
    row(start + i * quarter, i === 0 ? cells : [])
  );
const kept = (rows: readonly { readonly bucket: number }[]) =>
  hourlyRows(from, rows).map((r) => r.bucket);
const whole = (start: number) =>
  Array.from({ length: 4 }, (_, i) => start + i * quarter);

test("a consistent hour, an idle hour and older or priceless summaries are kept", () => {
  assert.deepEqual(kept(hourOf(from, [cell()])), whole(from));
  assert.deepEqual(kept(hourOf(from, [])), whole(from));
  // Seals written before the two comparisons existed omit both.
  const { allFreshUsd, cacheSavingsUsd, ...older } = summary();
  assert.ok(allFreshUsd !== undefined && cacheSavingsUsd !== undefined);
  const legacy = { ...cell(), summary: older };
  assert.deepEqual(kept(hourOf(from, [legacy])), whole(from));
  const lostPrices = cell({ allFreshUsd: null, cacheSavingsUsd: null });
  assert.deepEqual(kept(hourOf(from, [lostPrices])), whole(from));
  const unknown = cell({
    estimatedUsd: null,
    allFreshUsd: null,
    cacheSavingsUsd: null,
  });
  assert.deepEqual(kept(hourOf(from, [unknown])), whole(from));
});

test("a premium and a zero duration are valid", () => {
  const premium = cell({
    estimatedUsd: 0.0011,
    cacheSavingsUsd: -0.0001,
  });
  assert.deepEqual(kept(hourOf(from, [premium])), whole(from));
  assert.deepEqual(
    kept(hourOf(from, [cell({ generationMs: 0 })])),
    whole(from)
  );
});

test("contradictions withhold the hour", () => {
  const cases = [
    ["duplicate cell", [cell(), cell()]],
    ["cache above input", [cell({ cacheRead: 95, cacheWrite: 10 })]],
    ["more failures than requests", [cell({ failures: 2 })]],
    ["missing request count", [cell({ requests: undefined })]],
    ["truncated histogram", [cell({ latency: [0, 0] })]],
    ["one comparison without the other", [cell({ cacheSavingsUsd: null })]],
    [
      "savings beyond the cached share",
      [cell({ estimatedUsd: 0.0002, cacheSavingsUsd: 0.0008 })],
    ],
    ["impossible duration", [cell({ generationMs: 7 })]],
    ["negative tokens", [cell({ output: -1 })]],
    ["cells that are not a list", ""],
  ] as const;
  for (const [name, cells] of cases) {
    assert.deepEqual(kept(hourOf(from, cells)), [], name);
  }
});

test("a malformed extra row cannot hide behind four valid quarters", () => {
  const rows = [...hourOf(from, [cell()]), row(from + quarter, "")];
  assert.deepEqual(kept(rows), []);
});

test("one bad hour leaves its neighbours untouched", () => {
  const rows = [
    ...hourOf(from, [cell()]),
    ...hourOf(from + hour, [cell({ failures: 2 })]),
    ...hourOf(from + 2 * hour, []),
  ];
  assert.deepEqual(kept(rows), [...whole(from), ...whole(from + 2 * hour)]);
});
