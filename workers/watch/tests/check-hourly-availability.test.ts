import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

import type { JsonObject } from "effect/Schema";
import { beforeAll, test } from "vitest";

import { checkHourlyAvailability } from "../src/check-hourly-availability.ts";

const minute = 60_000;
const hour = 60 * minute;
const check = (
  scheduledAt: number,
  failed = false,
  checkedAt = scheduledAt
) => ({ scheduledAt, checkedAt, failed });
const sample = {
  schema: "watch-hourly-availability-v1",
  source: "independent-service-checks",
  from: 0,
  to: 2 * hour,
  asOf: 2 * hour,
  schedule: { intervalMs: 30 * minute, offsetMs: 0 },
  checks: [check(0), check(30 * minute, true), check(hour, true)],
};
const encode = (value: JsonObject) => Buffer.from(JSON.stringify(value));
const run = (value: JsonObject) =>
  checkHourlyAvailability(encode(value))?.hours;
const answer = [
  {
    from: 0,
    to: hour,
    state: "mixed",
    expected: 2,
    observed: 2,
    failed: 1,
    missing: 0,
    availability: 0.5,
  },
  {
    from: hour,
    to: 2 * hour,
    state: "unknown",
    expected: 2,
    observed: 1,
    failed: 1,
    missing: 1,
    availability: null,
  },
];

test("a failure survives retries, duplicates and incomplete coverage", () => {
  const checks = [
    ...sample.checks,
    check(hour),
    check(30 * minute),
    check(0),
    check(hour, true, hour + 1),
  ];
  for (const rows of [checks, checks.toReversed(), sample.checks]) {
    assert.deepEqual(run({ ...sample, checks: rows }), answer);
  }
  assert.deepEqual(
    run({ ...sample, checks: [] })?.map((row) => [
      row.state,
      row.observed,
      row.missing,
      row.availability,
    ]),
    [
      ["unknown", 0, 2, null],
      ["unknown", 0, 2, null],
    ]
  );
});

test("completed checks belong to one scheduled slot and one UTC hour", () => {
  const checks = [
    check(0, false, 30 * minute - 1),
    check(30 * minute, false, hour - 1),
    check(hour, true),
    check(90 * minute, true, 2 * hour - 1),
  ];
  assert.deepEqual(
    run({ ...sample, checks })?.map((row) => [
      row.state,
      row.failed,
      row.availability,
    ]),
    [
      ["available", 0, 1],
      ["unavailable", 2, 0],
    ]
  );
  for (const invalid of [
    check(1),
    check(2 * hour),
    check(-1),
    check(hour, false, hour - 1),
    check(0, true, 30 * minute),
    check(30 * minute, false, hour),
  ]) {
    assert.equal(run({ ...sample, checks: [...checks, invalid] }), undefined);
  }
  const schedule = { intervalMs: hour, offsetMs: hour - 1 };
  assert.equal(
    run({ ...sample, schedule, checks: [check(hour - 1, false, hour)] }),
    undefined
  );
  assert.equal(
    run({ ...sample, schedule, checks: [check(hour - 1)] })?.[0]?.availability,
    1
  );
});

test("one epoch schedule continues across midnight and separately calculated hours", () => {
  const from = Date.UTC(2028, 1, 29, 23);
  const to = from + 3 * hour;
  const schedule = { intervalMs: 7 * minute, offsetMs: 15_000 };
  const checks = [];
  for (let at = from + 15_000; at < to; at += minute) {
    if (at % schedule.intervalMs === schedule.offsetMs) {
      checks.push(check(at, false, at + 1));
    }
  }
  const input = { ...sample, from, to, asOf: to + 1, schedule, checks };
  const result = run(input);
  assert.ok(result);
  assert.equal(result.length, 3);
  assert.equal(
    result.reduce((sum, row) => sum + row.expected, 0),
    checks.length
  );
  assert.ok(result.every((row) => row.availability === 1));
  assert.ok(new Set(result.map((row) => row.expected)).size > 1);
  for (const row of result) {
    assert.deepEqual(
      run({
        ...input,
        from: row.from,
        to: row.to,
        checks: checks.filter(
          (c) => c.scheduledAt >= row.from && c.scheduledAt < row.to
        ),
      }),
      [row]
    );
  }
});

test("refuse unfinished, ambiguous and unbounded windows and invalid schedules", () => {
  for (const invalid of [
    { from: 1 },
    { to: hour + 1 },
    { from: 2 * hour },
    { from: 3 * hour },
    { asOf: 2 * hour - 1 },
    { to: 169 * hour, asOf: 169 * hour },
    { asOf: Number.MAX_SAFE_INTEGER },
    { asOf: -1 },
    { schedule: { intervalMs: 0, offsetMs: 0 } },
    { schedule: { intervalMs: hour + 1, offsetMs: 0 } },
    { schedule: { intervalMs: minute, offsetMs: minute } },
    { schedule: { intervalMs: minute, offsetMs: -1 } },
    { schedule: { intervalMs: 1000.5, offsetMs: 0 } },
    { schedule: { intervalMs: minute } },
  ]) {
    assert.equal(run({ ...sample, checks: [], ...invalid }), undefined);
  }
  const to = 8_640_000_000_000_000;
  assert.equal(
    run({
      ...sample,
      from: to - hour,
      to,
      asOf: to,
      schedule: { intervalMs: hour, offsetMs: hour - 1 },
      checks: [check(to - 1)],
    })?.[0]?.availability,
    1
  );
});

test("only the named independent stream with closed fields is accepted", () => {
  const text = JSON.stringify(sample);
  for (const bytes of [
    encode({ ...sample, source: "traffic" }),
    encode({ ...sample, source: "quota" }),
    encode({ ...sample, source: "readiness" }),
    encode({ ...sample, source: "heartbeat" }),
    encode({
      owner: "demo",
      checkedAt: 0,
      minutes: [{ at: 0, failed: false }],
    }),
    encode({ ...sample, checks: [{ ...check(0), person: "private-marker" }] }),
    encode({
      ...sample,
      schedule: { ...sample.schedule, token: "private-marker" },
    }),
    encode({ ...sample, extra: true }),
    encode({ ...sample, checks: [{ ...check(0), failed: 0 }] }),
    Buffer.from(text.replace('"failed":false', '"failed":true,"failed":false')),
    Buffer.from(text.replace('"from":0', '"from":1,"from":0')),
    Buffer.from(text.replace('"asOf":7200000', '"asOf":7200000.00000000001')),
    Buffer.from("{"),
    Buffer.from([255]),
    Buffer.from(text.padEnd(2 * 1024 * 1024 + 1)),
  ]) {
    assert.equal(checkHourlyAvailability(bytes), null);
  }
});

const command = (input: Buffer, args: string[] = []) =>
  spawnSync(process.execPath, ["src/check-hourly-availability.ts", ...args], {
    input,
    encoding: "utf-8",
  });
let ok: ReturnType<typeof command>;
let refused: ReturnType<typeof command>;
let extra: ReturnType<typeof command>;
beforeAll(() => {
  ok = command(encode(sample));
  refused = command(encode({ ...sample, private: "private-marker" }));
  extra = command(encode(sample), ["private-marker"]);
});

test("the real stdin command prints only hourly totals or fixed diagnostics", () => {
  assert.equal(ok.status, 0);
  assert.equal(ok.stderr, "");
  assert.equal(ok.stdout, `${JSON.stringify({ hours: answer })}\n`);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, "");
  assert.equal(refused.stderr, "Invalid service check history.\n");
  assert.equal(extra.status, 2);
  assert.equal(extra.stdout, "");
  assert.equal(
    extra.stderr,
    "Expected Watch JSON on stdin and no arguments.\n"
  );
});
