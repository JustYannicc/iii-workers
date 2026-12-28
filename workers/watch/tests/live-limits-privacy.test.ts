import assert from "node:assert/strict";

import { Schema } from "effect";
import { currentLimits, LiveLimitsView } from "health-contract/live-limits";
import { test } from "vitest";

import { limitReport } from "../src/live-limits-view.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";

const snapshot = (routes: readonly Route[]) => {
  const closing = sample(start, routes);
  const answer = limitReport({
    closing,
    latest: closing,
    close: start,
    now: start,
    since: undefined,
    reserve: 0.45,
  });
  assert.ok(Schema.is(LiveLimitsView)(answer));
  return answer;
};

test("a known exhausted Opus week cannot distinguish a full second week or either side of the reserve", () => {
  const empty = route(start, [0, 0, 10_000], "empty");
  const pair = (used: number) =>
    snapshot([empty, route(start, [0, 0, used], "other")]);
  const full = pair(0);
  assert.deepEqual(full.rows[2], {
    provider: "claude",
    name: "Opus",
    total: 2,
    measured: 2,
    without: 0,
    cadence: "quarter",
    upper: 50,
  });
  assert.deepEqual(pair(1), full);
  assert.deepEqual(pair(1100), full);
  assert.deepEqual(pair(1999), full);
  assert.doesNotMatch(
    JSON.stringify(full),
    /reset|percent"|observedAt|validUntil|empty|other/u
  );
});

const single = (used: number, delay: number) => {
  const a = route(start, [used, used]);
  return snapshot([
    {
      ...a,
      windows: a.windows.map((w) => ({ ...w, resetAt: start + delay })),
    },
  ]);
};

test("singleton bands hide zero, full and first-use time, even across a hidden reset", () => {
  const first = single(10_000, 6000);
  assert.deepEqual(single(9000, 5 * minute), first);
  assert.deepEqual(single(0, 10 * minute), single(1, minute));
  assert.deepEqual(currentLimits(first, start + 15 * minute - 1), first);
  assert.equal(currentLimits(first, start + 15 * minute), undefined);
});

test("one older subscription keeps a row coarse through the quarter, even if it rolls or disappears", () => {
  const since = start - 10 * minute;
  const newSlot = route(start, [0, 0], "new");
  const older = route(
    start,
    [3000, 3000],
    "old",
    "model",
    start - 299 * minute
  );
  const closing = sample(start, [newSlot, older]);
  const answer = (latest: typeof closing | undefined) =>
    limitReport({
      closing,
      latest,
      close: start,
      now: start + 2 * minute,
      since,
      reserve: 0.2,
    });
  const initial = answer(undefined);
  assert.deepEqual(
    initial?.rows.map((r) => r.cadence),
    ["quarter", "quarter"]
  );
  const later = start + 2 * minute;
  assert.deepEqual(
    answer(sample(later, [route(later, [1000, 1000], "new")])),
    initial
  );
  assert.deepEqual(
    answer(
      sample(later, [
        route(later, [1000, 1000], "new"),
        route(later, [5000, 5000], "old", "model", later),
      ])
    ),
    initial
  );
});

test("a band never tells an unused limit from one that has started", () => {
  const used = route(start, [0, 0]);
  const idle = {
    ...used,
    windows: used.windows.map((w) => ({ ...w, resetAt: null })),
  };
  assert.deepEqual(snapshot([idle]), snapshot([used]));
  assert.deepEqual(snapshot([idle]).rows.length, 2);
});

test("an unused limit needs a full period of verified enrollment before live figures return", () => {
  const a = route(start, [0, 0]);
  const closing = sample(start, [
    { ...a, windows: a.windows.map((w) => ({ ...w, resetAt: null })) },
  ]);
  const cadences = (since: number) =>
    limitReport({
      closing,
      latest: closing,
      close: start,
      now: start,
      since,
      reserve: 0.2,
    })?.rows.map((r) => r.cadence);
  const hours = 5 * 60 * minute;
  assert.deepEqual(cadences(start - hours + 1), ["quarter", "quarter"]);
  assert.deepEqual(cadences(start - hours), ["live", "quarter"]);
  assert.deepEqual(cadences(start - 7 * 24 * 60 * minute), ["live", "live"]);
});

test("a reset, a shared key or a provider clock just ahead never removes a band", () => {
  const taken = start - 59_000;
  const at = (resetAt: number) => {
    const a = route(taken, [5500, 3500]);
    const closing = sample(taken, [
      {
        ...a,
        windows: a.windows.map((w, i) => (i ? w : { ...w, resetAt })),
      },
    ]);
    return limitReport({
      closing,
      latest: undefined,
      close: start,
      now: start,
      since: undefined,
      reserve: 0.2,
    });
  };
  const after = at(start + 1000);
  assert.equal(after?.rows.length, 2);
  assert.deepEqual(at(start), after);
  assert.deepEqual(at(start - 1000), after);

  const early = route(start - 3000, [1000, 1000]);
  const windows = early.windows.map((w) => ({ ...w, shared: true }));
  const first = { ...early, windows };
  const second = { ...first, account: "second key", observedAt: start };
  const other = route(start, [1000, 1000], "other");
  assert.deepEqual(
    snapshot([first, second, other]).rows.map((r) => [r.measured, r.total]),
    [
      [2, 2],
      [2, 2],
    ]
  );

  const plain = route(start, [0, 0]);
  const ahead = (ms: number) =>
    snapshot([
      {
        ...plain,
        windows: plain.windows.map((w) => ({
          ...w,
          resetAt: start + (w.periodMs ?? 0) + ms,
        })),
      },
    ]).rows;
  assert.equal(ahead(0).length, 2);
  assert.deepEqual(ahead(minute), ahead(0));
  assert.deepEqual(ahead(minute + 6000), []);
});

test("a provider clock a minute ahead cannot pass off an earlier window as a later one", () => {
  const a = route(start, [1000, 1000], "a", "model", start - 10 * minute);
  const closing = sample(start, [a]);
  const cadences = (since: number) =>
    limitReport({
      closing,
      latest: closing,
      close: start,
      now: start,
      since,
      reserve: 0.2,
    })?.rows.map((r) => r.cadence);
  assert.deepEqual(cadences(start - 11 * minute), ["live", "live"]);
  assert.deepEqual(cadences(start - 11 * minute + 1), ["quarter", "quarter"]);
});
