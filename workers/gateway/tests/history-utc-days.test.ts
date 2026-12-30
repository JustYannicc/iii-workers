import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { Result } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import { historySync, usageSource } from "../src/contracts.ts";
import { FIXTURE_NOW } from "./fixtures.ts";
import { harness } from "./harness.ts";
import { event, historyHarness, lab, model } from "./history-fixtures.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The first moment, in UTC, of the day `back` days before the fixture's. */
const start = (back: number) =>
  Math.floor(FIXTURE_NOW / DAY) * DAY - back * DAY;
const day = (back: number) => new Date(start(back)).toISOString().slice(0, 10);
const lastDays = (back: number) => ({ from: day(back), to: day(0) });

type Rows = Parameters<typeof historyHarness>[1]["rows"];
const filled = async (
  context: TestContext,
  rows: Rows,
  more: Partial<Parameters<typeof historyHarness>[1]> = {}
) => {
  const stub = historyHarness(context, { rows, start: false, ...more });
  await stub.run(call(historySync, {}));
  return stub;
};

type Asked = typeof usageSource.input.Type;
type Stub = Pick<ReturnType<typeof harness>, "run">;
const answerOf = async (stub: Stub, asked: Asked) =>
  Result.getOrThrow(await stub.run(call(usageSource, asked)));
const failureOf = async (stub: Stub, asked: Asked) => {
  const result = await stub.run(call(usageSource, asked));
  return Result.isFailure(result) ? result.failure._tag : undefined;
};

const usage = {
  cache_read: 10,
  cache_write: 0,
  failed: 0,
  input: 90,
  model,
  output: 20,
  provider: lab,
  requests: 1,
  unpriced: 0,
};
/** 90 at $2, 20 at $8 and 10 from the cache at $0.20 a million. */
const COST = (90 * 2 + 20 * 8 + 10 * 0.2) / 1_000_000;

test("requests are added up by day in UTC, whatever the reporting time zone, and days are complete once covered", async (context) => {
  const stub = await filled(
    context,
    [
      event(1, start(3) + HOUR),
      event(2, start(2)),
      event(3, start(2) + DAY - 1),
      event(4, start(0)),
    ],
    { timeZone: "Pacific/Auckland" }
  );
  const answer = await answerOf(stub, lastDays(4));
  assert.deepEqual(
    answer.days.map(({ complete, day: date, models }) => [
      date,
      complete,
      models.map(({ requests }) => requests),
    ]),
    [
      // The history begins in the middle of the first day. The day after the second had no request.
      [day(3), false, [1]],
      [day(2), true, [2]],
      [day(1), true, []],
      [day(0), false, [1]],
    ]
  );
  assert.equal(answer.until_ms, FIXTURE_NOW);
  const { cost_usd: cost, ...rest } = answer.days[0]?.models[0] ?? {};
  assert.deepEqual(rest, usage);
  assert.ok(Math.abs((cost ?? 0) - COST) < 1e-12);
  assert.deepEqual(answer.covers, [
    { agents: [], provider: lab, whole: false },
  ]);
});

test("what has no price, failed or came without tokens is told apart", async (context) => {
  const at = start(1) + HOUR;
  const tokenless = {
    cache_read_tokens: 0,
    input_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 0,
  };
  const stub = await filled(context, [
    event(1, at),
    { ...event(2, at), model: "unpriced-model" },
    { ...event(3, at), ...tokenless, fail_status_code: 429, failed: true },
  ]);
  const { days } = await answerOf(stub, lastDays(1));
  assert.deepEqual(
    days[0]?.models.map((one) => [
      one.model,
      one.requests,
      one.failed,
      one.unpriced,
      one.cost_usd !== undefined,
    ]),
    [
      [model, 2, 1, 0, true],
      ["unpriced-model", 1, 0, 1, false],
    ]
  );
});

test("an old request with less input than cache makes its day incomplete", async (context) => {
  const stub = await filled(context, [
    event(1, start(3)),
    { ...event(2, start(2) + HOUR), cache_read_tokens: 500 },
    event(3, start(1) + HOUR),
  ]);
  const { days } = await answerOf(stub, lastDays(2));
  assert.deepEqual(
    days.map(({ complete }) => complete),
    [false, true, false]
  );
});

test("names the page would refuse or the history keeps as a hash are one row, unknown", async (context) => {
  const at = start(1) + HOUR;
  const stub = await filled(context, [
    { ...event(1, at), model: "a name with spaces" },
    { ...event(2, at), model: "Another Private Name" },
    { ...event(3, at), auth_provider_snapshot: "some/provider" },
  ]);
  const { covers, days } = await answerOf(stub, lastDays(1));
  assert.deepEqual(
    days[0]?.models
      .map((one) => [one.provider, one.model, one.requests])
      .toSorted((a, b) => String(a).localeCompare(String(b))),
    [
      [lab, "unknown", 2],
      ["unknown", model, 1],
    ].toSorted((a, b) => String(a).localeCompare(String(b)))
  );
  assert.deepEqual(
    covers
      .map(({ provider }) => provider)
      .toSorted((a, b) => a.localeCompare(b)),
    [lab, "unknown"]
  );
});

test("the setting says which agents come through the proxy", async (context) => {
  const covers = [
    { agents: ["example-agent", "another"], provider: lab, whole: true },
    { agents: ["third"], provider: "not-used", whole: false },
  ];
  const stub = await filled(context, [event(1, start(1))], { covers });
  const answer = await answerOf(stub, lastDays(1));
  assert.deepEqual(answer.covers, covers);
});

const table = (path: string) => {
  const db = new DatabaseSync(path);
  try {
    return db
      .prepare("SELECT * FROM utc_days ORDER BY source, day, lab, model")
      .all()
      .map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};
const change = (path: string, sql: string) => {
  const db = new DatabaseSync(path);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};

test("a file from before the table gets it from its requests, and until then the answer says so", async (context) => {
  const rows = [
    event(1, start(3)),
    event(2, start(2) + HOUR),
    { ...event(3, start(2) + HOUR), cache_read_tokens: 500 },
  ];
  const stub = await filled(context, rows);
  const kept = table(stub.path);
  assert.equal(kept.length, 2);
  change(
    stub.path,
    "DROP TRIGGER utc_day_added; DROP TRIGGER utc_day_removed; DROP TABLE utc_days"
  );
  const next = historyHarness(context, {
    path: stub.path,
    rows: [...rows, event(4, start(0))],
    start: false,
  });
  assert.equal(await failureOf(next, lastDays(3)), "HistoryReadFailure");
  await next.run(call(historySync, {}));
  assert.deepEqual(table(next.path).slice(0, 2), kept);
  assert.equal(table(next.path).length, 3);
});

test("requests that are deleted leave the table, to the last one", async (context) => {
  const stub = await filled(context, [
    event(1, start(2)),
    event(2, start(1)),
    event(3, start(1) + HOUR),
  ]);
  const before = table(stub.path);
  change(stub.path, `DELETE FROM events WHERE at = ${start(1) + HOUR}`);
  const after = table(stub.path);
  assert.equal(after.length, 2);
  assert.deepEqual(after[1], { ...before[0], day: start(1) / DAY });
  change(stub.path, "DELETE FROM events");
  assert.deepEqual(table(stub.path), []);
});

test.each([
  ["no date", { from: "yesterday", to: day(0) }],
  ["a date there is not", { from: "2026-02-30", to: "2026-03-01" }],
  ["the wrong order", { from: day(0), to: day(1) }],
  ["367 days", { from: day(366), to: day(0) }],
])("%s is refused", async (_what, asked) => {
  const stub = harness({});
  assert.equal(await failureOf(stub, asked), "HistoryReadFailure");
});

test("366 days are answered, and without any history the answer is empty", async (context) => {
  const stub = historyHarness(context, { rows: [], start: false });
  assert.deepEqual(await answerOf(stub, lastDays(365)), {
    covers: [],
    days: [],
    title: "Model gateway",
    until_ms: 0,
  });
});
