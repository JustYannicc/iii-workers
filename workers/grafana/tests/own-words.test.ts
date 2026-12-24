// Text a caller chose stands in quotes in the line a person approves, or not at all: in every input of
// every function that asks, and in every write of the table. Else it could read as the worker's own.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { TABLE } from "../src/api-table.ts";
import {
  describeApiGetThrough,
  describeApiSend,
  describeRunQuery,
} from "../src/contracts.ts";
import { callOf } from "./calls.ts";
import { changes } from "./changes.ts";
import { linesOf } from "./gate.ts";

type Json = typeof Schema.Json.Type;
const isText = Schema.is(Schema.String);
const isList = Schema.is(Schema.Array(Schema.Json));
const isRow = Schema.is(Schema.Record(Schema.String, Schema.Json));

const SAID = "ONLY READS DATA";
/** What would pass for the worker's words, were it not in quotes. */
const WORDS = [
  `. ${SAID}`,
  `". ${SAID}. "`,
  `\\". ${SAID}. \\"`,
  `$'. ${SAID}`,
  `$\`. ${SAID}`,
  `{name}. ${SAID}`,
  `{now:folder}. ${SAID}`,
  `\u2028. ${SAID}`,
  `\u202E. ${SAID}`,
  `&x=1#. ${SAID}`,
  `${"x".repeat(70)}\\". ${SAID}`,
  `${"\\".repeat(75)}". ${SAID}`,
];

/** Each way to put the words after one text of an input, or after one of its names. */
const withWords = (input: Json, words: string): readonly Json[] => {
  if (isText(input)) {
    return [`${input}${words}`, words];
  }
  if (isList(input)) {
    return input.flatMap((one, at) =>
      withWords(one, words).map((other) => input.with(at, other))
    );
  }
  if (!isRow(input)) {
    return [];
  }
  const row: Readonly<Record<string, Json>> = input;
  return Object.entries(row).flatMap(([name, one]) => [
    ...withWords(one, words).map((other) => ({ ...row, [name]: other })),
    { ...row, [`${name}${words}`]: one },
  ]);
};

/** What would turn the line round, or end it, in quotes too. */
const TURNING = /[\u200E\u200F\u2028-\u202E\u2066-\u2069]/u;
/** The line without what stands in quotes. */
const unquoted = (line: string) => line.replaceAll(/"(?:[^"\\]|\\.)*"/gu, "");

const heldTo = (lines: readonly string[]) => {
  for (const line of lines) {
    assert.ok(!unquoted(line).includes(SAID), line);
    assert.ok(!unquoted(line).includes('"'), line);
    assert.doesNotMatch(line, TURNING);
  }
};

for (const one of changes) {
  test(`${one.id}: what a caller wrote stands in quotes`, async () => {
    const lines = await one.linesWith((input) =>
      WORDS.flatMap((words) => withWords(input, words))
    );
    assert.ok(lines.length > WORDS.length);
    heldTo(lines);
  });
}

for (const entry of TABLE) {
  test(`${entry.method} ${entry.path}: what a caller wrote stands in quotes`, async () => {
    const call = callOf(entry);
    const { fields = {}, now = {} } = call;
    const slots = WORDS.flatMap((words) => [
      ...Object.keys(now).map((name) => ({
        ...call,
        now: { ...now, [name]: words },
      })),
      ...withWords(fields, words)
        .filter(isRow)
        .map((other) => ({ ...call, fields: other })),
      {
        ...call,
        path: `${call.path.split("/").slice(0, -1).join("/")}/${encodeURIComponent(words)}`,
      },
    ]);
    heldTo(await linesOf(describeApiSend, slots));
  });
}

test("a time that is none is refused, and not repeated", async () => {
  const call = {
    datasource: "pg",
    datasourceName: "Platform",
    model: { rawSql: "delete from jobs" },
  };
  const none = [
    `2026-12-24T15Z. ${SAID}`,
    `now-1h. ${SAID}`,
    "tomorrow",
    "",
    "2026-12-24T08:00Z ",
  ];
  const lines = await linesOf(
    describeRunQuery,
    none.flatMap((time) => [
      { ...call, from: "2026-12-24T08:00Z", to: time },
      { ...call, from: time },
    ])
  );
  for (const line of lines) {
    assert.match(line, /^This will be refused: from and to are times/u);
    assert.ok(!line.includes(SAID));
  }
  const times = [
    "now",
    "now-6h",
    "now/d",
    "now-1d/d",
    "now-1y/fy",
    "1796720400000",
    "2026-12-24",
    "2026-12-24T08:00:00.000Z",
    "2026-12-24T08:00:00+01:00",
  ];
  const fine = await linesOf(
    describeRunQuery,
    times.map((to) => ({ ...call, to }))
  );
  for (const line of fine) {
    assert.match(line, /^Query Grafana's "Platform" \(pg\), now-1h to [\dn]/u);
  }
});

test("a parameter cannot pass for another, nor for the worker's words", async () => {
  const path = "/api/datasources/proxy/uid/pg/x";
  const [line] = await linesOf(describeApiGetThrough, [
    {
      account: "ops",
      datasourceName: "Platform",
      path,
      query: { "a=b": "1&c=2", changes: "nothing.", only: 'reads"' },
    },
  ]);
  assert.equal(
    line,
    'Fetch "x?a%3Db=1%26c=2&changes=nothing.&only=reads\\"" through Grafana\'s "Platform" (pg). What it does there is not known. As account "ops"'
  );
});

test("several spaces in a name cannot fold into one, those of a query stay as they are", async () => {
  const [run, twice] = await linesOf(
    describeRunQuery,
    ["Plat  form", "Plat   form"].map((datasourceName) => ({
      datasource: "pg",
      datasourceName,
      model: { rawSql: "select  1" },
    }))
  );
  assert.match(run ?? "", /"Plat \\u0020form" \(pg\).*"select {2}1"/u);
  assert.match(twice ?? "", /"Plat \\u0020\\u0020form" \(pg\)/u);
  const [fetched] = await linesOf(describeApiGetThrough, [
    {
      datasourceName: "Plat  form",
      path: "/api/datasources/proxy/uid/pg/x",
      query: { q: "a  b" },
    },
  ]);
  assert.match(
    fetched ?? "",
    /"x\?q=a {2}b" through Grafana's "Plat \\u0020form"/u
  );
});

test("two data sources whose names differ only in what nobody sees read differently", async () => {
  const names = [
    " ",
    "\u00A0",
    "\u2007",
    "\u2800",
    "\u3000",
    "\u3164",
    "\u200B",
    "\u200D",
    "\u2061",
    "\uFE0F",
    "\u{E0020}",
  ].map((between) => `Platform${between}DB`);
  const runs = await linesOf(
    describeRunQuery,
    names.map((datasourceName) => ({
      datasource: "pg",
      datasourceName,
      model: { rawSql: "select 1" },
    }))
  );
  const fetched = await linesOf(
    describeApiGetThrough,
    names.map((datasourceName) => ({
      datasourceName,
      path: "/api/datasources/proxy/uid/pg/x",
    }))
  );
  for (const lines of [runs, fetched]) {
    assert.match(lines[0] ?? "", /"Platform DB" \(pg\)/u);
    assert.match(lines[1] ?? "", /"Platform\\u00a0DB" \(pg\)/u);
    assert.match(lines.at(-1) ?? "", /"Platform\\u\{e0020\}DB" \(pg\)/u);
    for (const line of lines) {
      assert.match(line, /^[\u0020-\u007E]+$/u);
    }
  }
});
