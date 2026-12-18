import assert from "node:assert/strict";

import { test } from "vitest";

import { empty } from "../src/aggregate.ts";
import { calendars, personDays } from "../src/calendar.ts";
import { quarter } from "../src/contracts.ts";
import { period } from "../src/queries.ts";
import type { Interval } from "../src/queries.ts";

const cell = (team: string, requests: number, model = "ordinary") => ({
  team,
  model,
  provider: "example",
  summary: { ...empty(), requests, attempts: requests, input: requests * 100 },
});

const days = [
  { from: 0, to: quarter },
  { from: quarter, to: 2 * quarter },
];
const idle = {
  certificate: { bucket: quarter, poolSafe: false, teams: [] },
  cells: [],
};
const twoTeams = {
  certificate: { bucket: 0, poolSafe: true, teams: ["one"] },
  cells: [cell("one", 10), cell("two", 2)],
};
const read = (row: Interval, breakdown = true, second: Interval = idle) =>
  period(
    days,
    new Map([
      [0, row],
      [quarter, second],
    ]),
    null,
    breakdown
  );

test("suppress the complement even with a certified pool and one large team", () => {
  const report = read(twoTeams);
  assert.equal(report.pool?.requests, 12);
  assert.deepEqual(report.teams, []);
  assert.deepEqual(report.models, []);
  assert.ok(!JSON.stringify(report).includes("ordinary"));
  assert.equal(report.personDays, null);
});

test("only release a breakdown with both policy and independent evidence for every cell", () => {
  const both = {
    certificate: {
      bucket: 0,
      poolSafe: true,
      teams: ["one", "two"],
      segments: true,
      cells: ["one", "two"].map((team) => ({
        team,
        provider: "example",
        model: "ordinary",
      })),
    },
    cells: [cell("one", 12), cell("two", 5)],
  };
  assert.equal(read(both).teams.length, 2);
  assert.deepEqual(
    read({ ...both, certificate: { ...both.certificate, cells: [] } }).models,
    []
  );
  assert.equal(read(both).models.length, 1);
  assert.deepEqual(read(both, false).teams, []);
  assert.deepEqual(read(both, false).models, []);
  const rare = { ...both, cells: [...both.cells, cell("two", 1, "rare")] };
  assert.deepEqual(read(rare).models, []);
  assert.equal(read(rare).teams.length, 2);
  assert.deepEqual(
    read({ ...both, certificate: { ...both.certificate, segments: false } })
      .models,
    []
  );
});

test("neither high call counts nor another day's certificate prove distinct contributors", () => {
  const unknown = {
    certificate: { bucket: quarter, poolSafe: false, teams: [] },
    cells: [cell("one", 2000)],
  };
  const hidden = read(twoTeams, true, unknown);
  assert.equal(hidden.state, "suppressed");
  assert.equal(hidden.pool, null);
  assert.equal(
    period(days, new Map([[0, twoTeams]]), null, true).state,
    "missing"
  );
  assert.equal(read(idle).pool?.requests, 0);
  assert.equal(read(idle).pool?.cacheShare, null);
});

test("normalize membership over local daylight saving days, including idle teams", () => {
  for (const [month, date, hours] of [
    [2, 31, 23],
    [9, 27, 25],
  ] as const) {
    const [first, second] = calendars(
      Date.UTC(2026, month, date),
      1,
      "Europe/Berlin"
    );
    assert.ok(first && second);
    const { from, to } = first;
    assert.equal(to - from, hours * 3_600_000);
    assert.equal(to, second.from);
    const half = (from + to) / 2;
    const intervals = [
      { team: "busy", from, to: half, enrolled: 3 },
      { team: "busy", from: half, to, enrolled: 5 },
      { team: "idle", from, to, enrolled: 2 },
    ];
    const active = new Set(["busy"]);
    assert.equal(personDays([first], { since: from, intervals }, active), 6);
    assert.equal(
      personDays([first], { since: from + 1, intervals }, active),
      null
    );
    assert.equal(
      personDays(
        [first],
        { since: from, intervals: intervals.slice(1) },
        active
      ),
      null
    );
    assert.equal(
      personDays(
        [first],
        { since: from, intervals: [...intervals, ...intervals] },
        active
      ),
      null
    );
  }
});

test("a certified subset proves a whole day without certifying new teams or models", () => {
  const rows = new Map<number, Interval>([
    [
      0,
      {
        certificate: {
          bucket: 0,
          poolSafe: true,
          teams: ["one"],
          segments: true,
          cells: [{ team: "one", provider: "example", model: "ordinary" }],
        },
        cells: [cell("one", 3)],
      },
    ],
    [
      quarter,
      {
        certificate: { bucket: quarter, poolSafe: false, teams: [] },
        cells: [cell("two", 1, "rare")],
      },
    ],
  ]);
  const result = period([{ from: 0, to: quarter * 2 }], rows, null, true);
  assert.equal(result.pool?.requests, 4);
  assert.deepEqual(result.teams, []);
  assert.deepEqual(result.models, []);
});

test("both cache amounts share the existing disclosure and legacy summaries stay unknown", () => {
  const matched = {
    ...twoTeams,
    cells: twoTeams.cells.map((entry) => ({
      ...entry,
      summary: {
        ...entry.summary,
        estimatedUsd: 2,
        allFreshUsd: 1,
        cacheSavingsUsd: -1,
      },
    })),
  };
  const combined = read(matched);
  assert.equal(combined.pool?.allFreshUsd, 2);
  assert.equal(combined.pool?.cacheSavingsUsd, -2);
  assert.deepEqual(combined.teams, []);
  assert.deepEqual(combined.models, []);
  assert.equal(
    read({
      ...matched,
      certificate: { ...matched.certificate, poolSafe: false },
    }).pool,
    null
  );
  assert.equal(period(days, new Map([[0, matched]]), null, true).pool, null);
  const visible = read({
    ...matched,
    certificate: {
      ...matched.certificate,
      segments: true,
      cells: [{ team: "one", model: "ordinary", provider: "example" }],
    },
    cells: matched.cells.slice(0, 1),
  });
  assert.equal(visible.teams[0]?.totals.cacheSavingsUsd, -1);
  assert.equal(visible.models[0]?.totals.allFreshUsd, 1);
  const previous = structuredClone(matched);
  for (const entry of previous.cells) {
    Reflect.deleteProperty(entry.summary, "cacheSavingsUsd");
    Reflect.deleteProperty(entry.summary, "allFreshUsd");
  }
  const legacy = read(previous);
  assert.equal(legacy.pool?.estimatedUsd, 4);
  assert.equal(legacy.pool?.allFreshUsd, null);
  assert.equal(legacy.pool?.cacheSavingsUsd, null);
  assert.equal(read(idle).pool?.cacheSavingsUsd, 0);
});
