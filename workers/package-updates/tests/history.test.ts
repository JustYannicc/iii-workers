import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { history } from "../src/contracts.ts";
import { historyLive } from "../src/history.ts";

const time = "2026-06-05T10:00:00+02:00";
const at = Date.parse("2026-06-05T08:00:00Z");
const window = { from: at, to: at + 1000 };
type Fixture = readonly (object | null)[] | Record<string, never> | null;
const read = async (value: Fixture, interval = window) =>
  await Effect.runPromise(
    Effect.gen(function* checkHistory() {
      yield* call(stateSet, { key: "history", scope: "iii-update", value });
      return yield* call(history, interval);
    }).pipe(
      Effect.provide(
        serve(historyLive).pipe(
          Layer.provideMerge(testLayer({ name: "package-updates" }))
        )
      )
    )
  );

const applied = {
  time,
  event: "applied",
  level: "info",
  summary: "iii 1.0.0 -> 1.0.1, sample 2.0.1 -> 2.0.2 (ready after 3s)",
};

test("reads only the requested interval and only installed versions", async () => {
  const result = await read([
    { ...applied, time: "2026-06-05T08:00:01Z" },
    { ...applied, unit: "omit", notes: ["omit"] },
    { ...applied, time: "2026-06-05T07:59:59Z" },
  ]);
  assert.deepEqual(result, {
    coverage: "partial",
    items: [
      {
        at,
        event: "applied",
        outcome: "applied",
        changes: [
          { name: "iii", previous: "1.0.0", next: "1.0.1" },
          { name: "sample", previous: "2.0.1", next: "2.0.2" },
        ],
      },
    ],
  });
});

test("plans, failures, and holds never supply changes or free text", async () => {
  const cases = [
    ["report-only", "info", "reported"],
    ["report-only", "error", "failed"],
    ["rolled-back", "error", "failed"],
    ["backup-failed", "error", "failed"],
    ["held", "info", "skipped"],
    ["skipped", "warn", "skipped"],
    ["behind", "warn", "reported"],
    ["up-to-date", "info", "reported"],
    ["applied-unchecked", "warn", "unknown"],
  ] as const;
  const result = await read(
    cases.map(([event, level]) => ({
      ...applied,
      event,
      level,
      item: "omit",
      summary: "would install sample 2.0.1 -> 2.0.2; omit",
    }))
  );
  assert.deepEqual(
    result.items,
    cases.map(([event, , outcome]) => ({
      at,
      event,
      outcome,
      changes: [],
    }))
  );
});

test("unrecognized events and ambiguous completions cannot claim a change", async () => {
  const result = await read([
    { ...applied, event: "omit" },
    { ...applied, summary: "sample 1.0.0 -> 1.0.1, truncated" },
    { ...applied, summary: "sample 1.0.0 -> 1.0.1, omit (ready after 3s)" },
    {
      ...applied,
      summary: "x 1.0.0 -> 1.0.1, x 1.0.1 -> 1.0.2 (ready after 1s)",
    },
    { ...applied, summary: "x 1.0.0 -> 1.0.0 (ready after 1s)" },
    { ...applied, level: "warn" },
  ]);
  assert.equal(result.coverage, "unknown");
  assert.equal(result.items.length, 6);
  assert.equal(result.items[0]?.event, "unknown");
  for (const item of result.items) {
    assert.equal(item.outcome, "unknown");
    assert.deepEqual(item.changes, []);
  }
});

test("missing, invalid and out-of-window evidence leaves coverage unknown", async () => {
  const fixtures: Fixture[] = [
    null,
    {},
    [],
    [null, {}, { ...applied, time: "2026-06-05T08:00:00" }],
    [{ ...applied, time: "2026-06-05T08:00:01Z" }],
  ];
  for (const result of await Promise.all(
    fixtures.map(async (fixture) => await read(fixture))
  )) {
    assert.deepEqual(result, { coverage: "unknown", items: [] });
  }
});

test("rejects invalid dates that would normalize into the interval", async () => {
  const from = Date.parse("2026-03-02T00:00:00Z");
  const result = await read(
    [
      { ...applied, time: "2026-02-30T00:00:00Z" },
      { ...applied, time: "2026-03-01T24:00:00Z" },
    ],
    { from, to: from + 1000 }
  );
  assert.deepEqual(result, { coverage: "unknown", items: [] });
});

test("rejects even a parseable line at the writer's truncation limit", async () => {
  const batch = Array.from(
    { length: 20 },
    (_, index) => `${String(index).padEnd(82, "a")} 1.0.0 -> 1.0.1`
  ).join(", ");
  const suffix = " (ready after 3s)";
  const summary = batch.padStart(2000 - suffix.length, "a") + suffix;
  assert.equal(summary.length, 2000);
  const result = await read([
    { ...applied, summary },
    { ...applied, summary: summary.slice(1) },
  ]);
  assert.deepEqual(result.items[0], {
    at,
    event: "applied",
    outcome: "unknown",
    changes: [],
  });
  assert.equal(result.items[1]?.changes.length, 20);
});

test("scans only the first hundred records, even with malformed rows", async () => {
  const rows = Array.from({ length: 99 }, () => null);
  const result = await read([...rows, applied, applied]);
  assert.equal(result.items.length, 1);
});

test("requires an ordered interval of at most seven days", () => {
  const accepts = Schema.is(history.input);
  assert.equal(accepts({ from: 0, to: 604_800_000 }), true);
  assert.equal(accepts({ from: at, to: at }), false);
  assert.equal(accepts({ from: 0, to: 604_800_001 }), false);
});

test("only calls the fixed state read and replaces its failure text", async () => {
  const requests: string[] = [];
  const failure = await Effect.runPromise(
    Effect.flip(call(history, window)).pipe(
      Effect.provide(
        serve(historyLive).pipe(
          Layer.provideMerge(
            testLayer({
              name: "package-updates",
              intercept: (made, proceed) => {
                if (made.functionId === history.id) {
                  return proceed;
                }
                requests.push(made.functionId);
                assert.deepEqual(made.payload, {
                  scope: "iii-update",
                  key: "history",
                });
                return Effect.fail(
                  new CallFailed({
                    functionId: made.functionId,
                    code: "TIMEOUT",
                    message: "omit",
                  })
                );
              },
            })
          )
        )
      )
    )
  );
  assert.deepEqual(requests, ["state::get"]);
  assert.equal(failure._tag, "HistoryUnavailable");
  assert.doesNotMatch(JSON.stringify(failure), /omit/u);
});
