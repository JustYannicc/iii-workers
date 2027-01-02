// When a query runs from and to: only a time Grafana itself reads, shown as what Grafana makes of it.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  describeRunQuery,
  queryDatasource,
  runQuery,
} from "../src/contracts.ts";
import { timeRead } from "../src/times.ts";
import { linesOf, unasked, untyped } from "./gate.ts";
import { ok } from "./harness.ts";
import { world } from "./there.ts";
import { NOT_READ, READ } from "./times.ts";

const CALL = {
  datasource: "pg",
  datasourceName: "Platform",
  model: { rawSql: "delete from jobs" },
};
const REFUSED =
  /^This will be refused: from and to are times as Grafana reads them: .*epoch milliseconds in 13 digits/u;

test("each form of a time is shown as what Grafana makes of it", () => {
  for (const [given, shown, from, to] of READ) {
    assert.equal(timeRead(given), shown);
    if (given.startsWith("now")) {
      assert.match(from, /^(?:19[2-9]|20[0-2])\d-/u, given);
      // What is shown in place of it is the same time.
      const same = READ.find(([other]) => other === shown);
      assert.deepEqual(same?.slice(2), [from, to]);
    } else {
      assert.equal(new Date(shown).toISOString(), from);
      assert.equal(from, to);
    }
  }
});

test("a time Grafana reads as 1970, or as another than it says, is refused at either end", async () => {
  const lines = await linesOf(
    describeRunQuery,
    NOT_READ.flatMap(([time]) => [
      { ...CALL, from: time },
      { ...CALL, from: "now-1h", to: time },
    ])
  );
  assert.equal(lines.length, NOT_READ.length * 2);
  for (const line of lines) {
    assert.match(line, REFUSED);
  }
  const ran = await unasked(
    untyped(runQuery),
    { ...CALL, from: "2026-12-24T08:00:00.000000Z" },
    world()
  );
  assert.match(ran.said, /at most three decimals/u);
  assert.deepEqual(ran.paths, []);
});

test("a read over a time Grafana reads otherwise is refused too, and says which to send", async () => {
  const query = { datasource: "prom", expr: "up" };
  const refused = await Promise.all(
    NOT_READ.flatMap(([time]) => [
      { ...query, from: time },
      { ...query, to: time },
    ]).map(
      async (input) => await unasked(untyped(queryDatasource), input, world())
    )
  );
  for (const { paths, said } of refused) {
    assert.match(
      said,
      /from and to are times as Grafana reads them: 2026-12-24T08:00:00Z/u
    );
    assert.deepEqual(paths, []);
  }
  const taken = await Promise.all(
    [{}, ...READ.map(([from]) => ({ from }))].map(
      async (range) =>
        await unasked(queryDatasource, { ...query, ...range }, () =>
          ok({ results: { A: { frames: [] } } })
        )
    )
  );
  for (const [at, { changes, said }] of taken.entries()) {
    assert.equal(changes.length, 1, `${READ[at - 1]?.[0]}: ${said}`);
  }
});

test("the line says a range whole, epoch milliseconds as a date", async () => {
  const ranges = [
    ["2026-12-24T08:00:00.000Z", "2026-12-24T14:30:12.345Z"],
    ["1796720400000", "1796724000000"],
    ["2026-12-23", "2026-12-24"],
    ["2026-12-24T08:00:00+01:00", "now"],
  ].map(([from = "", to = ""]) => ({ ...CALL, from, to }));
  const lines = await linesOf(describeRunQuery, ranges);
  assert.deepEqual(
    lines.map(
      (line) => /\(pg\), (?<range>.*?) if used: \{/u.exec(line)?.groups?.range
    ),
    [
      "2026-12-24T08:00Z to 14:30:12.345Z",
      "2026-12-08T09:00Z to 10:00Z",
      "2026-12-23T00:00Z to 2026-12-24T00:00Z",
      "2026-12-24T08:00+01:00 to now",
    ]
  );
});

test("a query with a time range of its own is refused, since Grafana may take that one", async () => {
  const range = { from: "0", to: "now" };
  const lines = await linesOf(
    describeRunQuery,
    ["timeRange", "_timeRange"].map((name) => ({
      ...CALL,
      model: { ...CALL.model, [name]: range },
    }))
  );
  assert.deepEqual(lines, [
    "This will be refused: its model has a time range of its own: leave timeRange out, and give from and to",
    "This will be refused: its model has a time range of its own: leave _timeRange out, and give from and to",
  ]);
});
