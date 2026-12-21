import assert from "node:assert/strict";

import { test } from "vitest";

import { empty } from "../src/aggregate.ts";
import type { Summary } from "../src/aggregate.ts";
import { compact } from "../src/cells.ts";
import { bounds, quarter } from "../src/contracts.ts";
import type { Turn } from "../src/contracts.ts";
import { hourlyRows } from "../src/hourly-cells.ts";
import { estimate } from "../src/prices.ts";
import type { Cost } from "../src/prices.ts";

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
  readonly measuredTokens?: number;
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
// A summary written before the two cost comparisons existed.
const older = (): Loose => {
  const { allFreshUsd: _fresh, cacheSavingsUsd: _saved, ...rest } = summary();
  return rest;
};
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
  const legacy = { ...cell(), summary: older() };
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

test("each check withholds the hour on its own", () => {
  const unpriced = {
    estimatedUsd: null,
    allFreshUsd: null,
    cacheSavingsUsd: null,
  };
  const two = { attempts: 2, requests: 2 };
  const huge = 4_294_967_295;
  const cases = [
    [
      "more requests than attempts",
      [cell({ requests: 2, failures: 2, blocked: 2 })],
    ],
    [
      "more blocked than failures",
      [cell({ ...two, failures: 1, blocked: 2, throttles: 2 })],
    ],
    ["throttles without unanswered attempts", [cell({ ...two, throttles: 1 })]],
    [
      "more histogram samples than requests",
      [cell({ latency: bounds.map((_, i) => (i < 2 ? 1 : 0)) })],
    ],
    [
      "more tokens than the attempts can hold",
      [cell({ ...unpriced, input: 2_147_483_648 })],
    ],
    ["an actual charge beyond the attempts", [cell({ actualUsd: 1_000_001 })]],
    [
      "savings beyond the cached tokens",
      [
        cell({
          ...two,
          estimatedUsd: 40,
          allFreshUsd: 100,
          cacheSavingsUsd: 60,
        }),
      ],
    ],
    [
      "an estimate beyond the tokens",
      [{ ...cell(), summary: { ...older(), estimatedUsd: 121 } }],
    ],
    [
      "comparisons that do not add up",
      [cell({ ...two, cacheSavingsUsd: 0.0003 })],
    ],
    ["comparisons without an estimate", [cell({ estimatedUsd: null })]],
    [
      "an older summary with one comparison",
      [{ ...cell(), summary: { ...older(), allFreshUsd: 0.001 } }],
    ],
    [
      "more attempts in a quarter than the writer can hold",
      [
        cell({ ...unpriced, attempts: huge, generationMs: null }, "small"),
        cell({ ...unpriced, attempts: huge, generationMs: null }, "large"),
      ],
    ],
  ] as const;
  for (const [name, cells] of cases) {
    assert.deepEqual(kept(hourOf(from, cells)), [], name);
  }
  const unsafe = cell({
    ...unpriced,
    attempts: huge,
    input: 5e15,
    generationMs: null,
  });
  const rows = [
    row(from, [unsafe]),
    row(from + quarter, [unsafe]),
    ...hourOf(from + 2 * quarter, []).slice(0, 2),
  ];
  assert.deepEqual(kept(rows), [], "an hourly total beyond a safe integer");
});

// A fixed seed keeps the run reproducible (Park and Miller's generator).
const random = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647;
  };
};

test("cells the writer builds from real priced attempts are always kept", () => {
  const draw = random(20_261_221);
  const pick = <A>(items: readonly [A, ...A[]]): A =>
    items[Math.floor(draw() * items.length)] ?? items[0];
  const count = () =>
    Math.floor(draw() ** 3 * pick([10, 10_000, 2_147_483_647]));
  const rate = () => pick([0, draw(), draw() * 15, draw() * 1_000_000]);
  const time = () => (draw() < 0.1 ? null : pick(bounds));
  const attempt = (cost: Cost | null) => {
    const input = count();
    const cacheRead = Math.floor(draw() * input);
    const turn: Turn = {
      team: "example",
      provider: "one",
      model: "small",
      bucket: from,
      status: pick(["ok", "throttled", "denied", "failed", "interrupted"]),
      input,
      output: count(),
      cacheRead,
      cacheWrite: Math.floor(draw() * (input - cacheRead)),
      latencyMs: time(),
      waitMs: time(),
      generationMs: time(),
      peakStreams: 1,
      final: draw() < 0.7,
      actualUsd: draw() < 0.8 ? null : draw() * 10,
    };
    return { turn, estimate: estimate(turn, cost), cost, stale: false };
  };
  for (let run = 0; run < 300; run += 1) {
    // Some catalogs leave out a cache rate; those attempts stay unpriced.
    const read = rate();
    const write = rate();
    const priced = { input: rate(), output: rate() };
    const catalogs: readonly [Cost, ...Cost[]] = [
      { ...priced, cache_read: read, cache_write: write },
      { ...priced, cache_read: read },
      { ...priced, cache_write: write },
      priced,
    ];
    const cost: Cost | null = draw() < 0.1 ? null : pick(catalogs);
    const attempts = run === 0 ? 2000 : 1 + Math.floor(draw() ** 2 * 50);
    const built = compact(
      Array.from({ length: attempts }, () => attempt(cost))
    );
    assert.equal(built.length, 1);
    assert.deepEqual(
      kept(hourOf(from, structuredClone(built))),
      whole(from),
      `run ${run}`
    );
  }
});

test("the measured total agrees with both known token counts", () => {
  for (const stored of [
    cell(),
    { ...cell(), summary: older() },
    cell({ allFreshUsd: null, cacheSavingsUsd: null }),
  ]) {
    assert.deepEqual(
      kept(hourOf(from, [{ ...stored, measuredTokens: 120 }])),
      whole(from)
    );
    for (const measuredTokens of [119, 121]) {
      assert.deepEqual(kept(hourOf(from, [{ ...stored, measuredTokens }])), []);
    }
  }
});

test("an incomplete attempt adds nothing to the measured total", () => {
  const unknown = {
    estimatedUsd: null,
    allFreshUsd: null,
    cacheSavingsUsd: null,
  };
  const limit = 2_147_483_647;
  for (const [changes, maximum] of [
    [{ input: null }, 0],
    [{ output: null }, 0],
    [{ attempts: 2, input: null }, limit + 20],
    [{ attempts: 2, output: null }, limit + 100],
    [{ attempts: 2, input: null, output: null }, 2 * limit],
    [{ attempts: 2, input: null, output: limit + 10 }, 2 * limit],
  ] as const) {
    const stored = cell({ ...unknown, ...changes });
    assert.deepEqual(kept(hourOf(from, [stored])), whole(from));
    assert.deepEqual(
      kept(hourOf(from, [{ ...stored, measuredTokens: maximum }])),
      whole(from)
    );
    for (const measuredTokens of [-1, 0.5, maximum + 1]) {
      assert.deepEqual(kept(hourOf(from, [{ ...stored, measuredTokens }])), []);
    }
  }
});
