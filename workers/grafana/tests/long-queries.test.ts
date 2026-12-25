// A query of any length: the person reads its beginning and that it may change data, with the words in
// it that do, and one longer than their card shows runs only where they were shown the whole call.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import {
  apiGetThrough,
  describeApiGetThrough,
  describeRunQuery,
  runQuery,
} from "../src/contracts.ts";
import { heldBy, heldByKeys, heldByPath } from "../src/query-words.ts";
import { allowed, allowedSigned, lineOf, linesOf, PUBLIC_KEY } from "./gate.ts";
import type { Has } from "./gate.ts";
import { ok } from "./harness.ts";
import { READS, WRITES } from "./queries.ts";
import { world } from "./there.ts";

/** Grafana with an empty answer to every query. */
const has: Has = (sent) => {
  if (sent.path.endsWith("/series")) {
    return ok({ data: [] });
  }
  return sent.path.endsWith("/query")
    ? ok({ results: { A: { frames: [] } } })
    : world()(sent);
};

const callOf = (model: typeof runQuery.input.Type.model) => ({
  datasource: "pg",
  datasourceName: "Platform",
  model,
});
const lineFor = async (model: typeof runQuery.input.Type.model) =>
  await lineOf(describeRunQuery, callOf(model));

/** A query of exactly that many characters that ends as told. */
const long = (length: number, end = " from jobs") =>
  `select ${"a, ".repeat(length)}`.slice(0, length - end.length) + end;

const LENGTHS = [120, 256, 257, 5000];

const MAY = "Runs with the data source's own rights: may change data";

test("a query of any length has a line that fits, with its beginning, its length and what in it changes data", async () => {
  const lines = await Promise.all(
    LENGTHS.map(async (length) => await lineFor({ rawSql: long(length) }))
  );
  for (const [at, line] of lines.entries()) {
    const written = JSON.stringify({ rawSql: long(LENGTHS[at] ?? 0) }).length;
    assert.ok(line.length <= 256, line);
    assert.match(line, /: \{"rawSql":"select a/u);
    const size =
      written > 256
        ? ` READ ALL ${written} CHARACTERS BELOW`
        : ` (${written} characters)`;
    assert.ok(line.includes(`…"${size}. ${MAY}. As `), line);
  }
  const short = await lineFor({ rawSql: "select 1" });
  assert.ok(short.includes(`: {"rawSql":"select 1"}. ${MAY}. As `), short);
});

test("a word that changes data is named wherever it stands, and named or not the line says that data may change", async () => {
  const lines = await Promise.all([
    lineFor({ rawSql: long(5000, "\nDELETE from jobs") }),
    lineFor({ rawSql: long(300, "; -- then\n\tdrop\n table jobs") }),
    lineFor({ steps: [{ q: long(300, "; truncate jobs") }] }),
    lineFor({ pipeline: [{ $out: "jobs" }] }),
  ]);
  assert.deepEqual(
    lines.map((line) => line.split(`${MAY}. `)[1]),
    [
      "Holds DELETE. As default account",
      "Holds DROP. As default account",
      "Holds TRUNCATE. As default account",
      "Holds $out. As default account",
    ]
  );
});

/** As long as people name things, over a range written out. */
const ORDINARY = {
  account: "acme-cloud",
  datasource: "3f1c9a52-7b0e-4d7e-9c55-0a6b1f2e8d44",
  datasourceName: "Production Postgres EU 01",
  from: "2026-12-24T08:00:00.000Z",
  to: "2026-12-24T14:30:00.000Z",
};

for (const [kind, queries] of Object.entries(READS)) {
  test(`twenty ordinary reads name nothing and are not refused: ${kind}`, async () => {
    assert.equal(queries.length, 20);
    assert.deepEqual(
      queries.filter(
        (query) => heldBy([query]).length + heldByKeys(query).length > 0
      ),
      []
    );
    const lines = await linesOf(
      describeRunQuery,
      queries.map((rawSql) => ({
        ...ORDINARY,
        model: { format: "table", rawSql },
      }))
    );
    for (const line of lines) {
      assert.match(line, /^Query Grafana's /u);
      assert.ok(line.includes(MAY) && !line.includes("Holds"), line);
    }
  });
}

test("each way to change data is named", () => {
  assert.deepEqual(
    WRITES.filter(([query, held]) => !heldBy([query]).includes(held)),
    []
  );
});

test("a query made to be slow to read is read at once", () => {
  const started = performance.now();
  for (const query of [
    `select f/*${"*/ /*".repeat(20_000)}*/(1)`,
    `select f/*${"*".repeat(100_000)}`,
    `select 1${" ".repeat(100_000)}from jobs`,
    `select '${"x' '".repeat(20_000)}'`,
    `${"\n".repeat(100_000)}delete from jobs`,
    `x${"_delete".repeat(20_000)}`,
    `${"show ".repeat(20_000)}delete`,
  ]) {
    heldBy([query]);
    heldByKeys(query);
    heldByPath(query);
  }
  assert.ok(performance.now() - started < 5000);
});

test("a path that says it changes something is named, one of a time or a count is not", () => {
  assert.deepEqual(
    [
      "jobs/5/delete",
      "api/v1/admin/tsdb/delete_series",
      "delete-old",
      "deleteJobs/5",
      "updatedAt",
      "api/v1/labels",
      "create_time",
      "jobs/update_rate",
      "last-updated",
    ].map(heldByPath),
    [["DELETE"], ["DELETE"], ["DELETE"], ["DELETE"], [], [], [], [], []]
  );
});

test("more words than fit are counted, and refuse nothing", async () => {
  const rawSql = [
    "delete from",
    "drop table",
    "truncate",
    "alter table",
    "grant all on",
    "revoke all on",
    "call",
  ]
    .map((verb) => `${verb} jobs;`)
    .join("\n");
  const call = {
    ...ORDINARY,
    model: { rawSql: `${long(5000)};\n${rawSql}` },
  };
  const [run, tight] = await linesOf(describeRunQuery, [
    call,
    { ...call, frames: 5, rows: 100 },
  ]);
  assert.match(
    run ?? "",
    /^Query .* may change data\. Holds [A-Z, ]+ and \d more\. As /u
  );
  // Where there is no room for one of them, the line still says that data may change.
  assert.match(tight ?? "", /^Query .* may change data\. (?:Holds .*)?As /u);
  assert.match(
    await lineOf(describeApiGetThrough, {
      path: "/api/v1/ngalert",
      query: { q: rawSql },
    }),
    /only reads\. Holds DELETE, DROP, .* and \d more\. As /u
  );
});

test("ordinary calls through a data source fit, with where they go and what the path says", async () => {
  const at = `/api/datasources/uid/${ORDINARY.datasource}/resources`;
  const { account, datasourceName } = ORDINARY;
  const [series, gone] = await linesOf(describeApiGetThrough, [
    {
      account,
      datasourceName,
      path: `${at}/api/v1/series`,
      query: {
        end: "1796724000",
        "match[]": 'http_requests_total{job="api",code=~"5.."}',
        start: "1796720400",
      },
    },
    {
      account,
      datasourceName,
      path: `${at}/api/v1/label/delete/values`,
      query: { limit: "1" },
    },
  ]);
  assert.match(
    series ?? "",
    /^Fetch "resources\/api\/v1\/series\?end=1796724000&match\[\]=http_requests_total.*&start=1796720400" through .*\. It only reads\. As /u
  );
  assert.match(
    gone ?? "",
    /^Fetch "resources\/api\/v1\/label\/delete\/values\?limit=1" through .* only reads\. Holds DELETE\. As /u
  );
});

test("the longer ordinary calls fit too, and the id gives way before the query", async () => {
  const at = `/api/datasources/uid/${ORDINARY.datasource}/resources`;
  const { account, datasourceName } = ORDINARY;
  const [logs] = await linesOf(describeApiGetThrough, [
    {
      account,
      datasourceName,
      path: `${at}/series`,
      query: {
        end: "2026-12-24T14:30:00Z",
        limit: "1000",
        match: '{app="checkout", namespace="production", level="error"}',
        start: "2026-12-24T08:00:00Z",
      },
    },
  ]);
  assert.match(
    logs ?? "",
    /^Fetch "resources\/series\?end=.*limit=1000.*level=\\"error\\"\}&start=/u
  );
  const most = {
    ...ORDINARY,
    frames: 5,
    from: "2026-12-23T08:12:34.567Z",
    maxDataPoints: 1000,
    rows: 100,
    to: "2026-12-24T14:30:12.345Z",
  };
  const [short, all, days] = await linesOf(describeRunQuery, [
    { ...most, model: { format: "table", rawSql: "select 1" } },
    { ...most, model: { format: "table", rawSql: long(5000) } },
    {
      ...ORDINARY,
      from: "2026-12-22T08:00:00.000Z",
      model: { format: "table", rawSql: long(5000) },
    },
  ]);
  assert.match(short ?? "", /^Query .*max 1000 points\/100 rows\/5 frames: /u);
  assert.match(short ?? "", /14:30:12\.345Z if used, max /u);
  // The fullest says the same in fewer characters.
  assert.match(
    all ?? "",
    /14:30:12\.345Z if used, ≤1000 points\/100 rows\/5 frames: .* Runs with the data source's rights: may change data\. As /u
  );
  assert.match(all ?? "", /^Query .* READ ALL 50\d\d CHARACTERS BELOW/u);
  assert.match(days ?? "", /\(3f1c9a52…\).*\{"format":"table","rawSql":"/u);
});

test("a line over a megabyte of anything is there at once", async () => {
  const started = performance.now();
  const texts = [
    "\u200B".repeat(1_000_000),
    "\u202E".repeat(1_000_000),
    `${"\u200B".repeat(100_000)};delete from a;drop table b;truncate c`,
    "e\u0301".repeat(500_000),
    '"'.repeat(1_000_000),
  ];
  const lines = await linesOf(describeRunQuery, [
    ...texts.map((rawSql) => callOf({ rawSql })),
    ...texts.map((datasourceName) => ({
      ...callOf({ rawSql: "select 1" }),
      datasourceName,
    })),
  ]);
  const parameters = [
    { ["&".repeat(1_000_000)]: "1" },
    { q: "&".repeat(1_000_000) },
    Object.fromEntries(
      Array.from({ length: 100_000 }, (_, at) => [`p${at}`, "x".repeat(9)])
    ),
  ];
  const fetched = await linesOf(
    describeApiGetThrough,
    parameters.map((query) => ({
      datasourceName: "Platform",
      path: "/api/datasources/uid/pg/health",
      query,
    }))
  );
  assert.match(
    fetched[0] ?? "",
    /^This will be refused: the person could not/u
  );
  assert.match(
    fetched[1] ?? "",
    /^Fetch "health\?q=.* READ ALL 1000\d{3} CHARACTERS/u
  );
  assert.match(
    fetched[2] ?? "",
    /^This will be refused: the person could not/u
  );
  assert.ok([...lines, ...fetched].every((line) => line.length <= 256));
  assert.ok(performance.now() - started < 10_000);
});

test("what the worker sets itself is not told, and a model for another data source is refused by name", async () => {
  const rawSql = "select 1";
  const own = { maxDataPoints: 9, rawSql, refId: "B" };
  const plain = await lineFor({ rawSql });
  assert.deepEqual(
    await Promise.all([
      lineFor({ ...own, datasource: { type: "postgres", uid: "pg" } }),
      lineFor({ ...own, datasource: "Platform" }),
      lineFor({ ...own, datasource: { uid: "$source" } }),
    ]),
    [plain, plain, plain]
  );
  const refused = await Promise.all([
    lineFor({ datasource: { uid: "other" }, rawSql }),
    lineFor({ datasource: "Payroll", rawSql }),
    lineFor({ datasourceId: 4, rawSql }),
  ]);
  assert.match(refused[0] ?? "", /names another data source, "other"/u);
  assert.match(refused[1] ?? "", /names another data source, "Payroll"/u);
  assert.match(refused[2] ?? "", /leave datasourceId out/u);
});

test("a long query runs only where the person was shown the whole call", async ({
  onTestFinished,
}) => {
  const input = callOf({ rawSql: long(5000, "\nDELETE from jobs") });
  const unsigned = await allowed(runQuery, input, has);
  assert.deepEqual(
    [unsigned.failure, unsigned.paths],
    ["not_shown_in_full", []]
  );

  const folder = mkdtempSync(path.join(tmpdir(), "grafana-key-"));
  const file = path.join(folder, "approval-receipt.pub");
  writeFileSync(file, PUBLIC_KEY);
  process.env.APPROVAL_RECEIPT_KEY_FILE = file;
  onTestFinished(() => {
    Reflect.deleteProperty(process.env, "APPROVAL_RECEIPT_KEY_FILE");
    rmSync(folder, { force: true, recursive: true });
  });
  const card = await allowedSigned(runQuery, input, has, false);
  assert.deepEqual([card.failure, card.changes], ["not_shown_in_full", []]);
  const whole = await allowedSigned(runQuery, input, has, true);
  assert.equal(whole.failure, undefined, whole.said);
  assert.match(
    JSON.stringify(whole.changes[0]?.body),
    /nDELETE from jobs","datasource":\{"uid":"pg"\}/u
  );
});

test("a long query in a path handed on is told the same way, and one of 256 characters needs no more", async () => {
  const through = {
    datasourceName: "Platform",
    path: "/api/datasources/uid/pg/resources/api/v1/series",
  };
  const line = await lineOf(describeApiGetThrough, {
    ...through,
    query: { q: long(5000, "; drop series jobs") },
  });
  assert.ok(line.length <= 256, line);
  assert.match(
    line,
    /" READ ALL 5\d{3} CHARACTERS BELOW through Grafana's "Platform" \(pg\)\. It only reads\. Holds DROP\. As /u
  );
  const ran = await allowed(
    apiGetThrough,
    { ...through, query: { q: long(256) } },
    has
  );
  assert.equal(ran.failure, undefined, ran.said);
  const longer = await allowed(
    apiGetThrough,
    { ...through, query: { q: long(257) } },
    has
  );
  assert.deepEqual([longer.failure, longer.paths], ["not_shown_in_full", []]);
});
