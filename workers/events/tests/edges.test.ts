// What a review broke on purpose: times no id can hold, text SQLite and JavaScript write
// differently, a millisecond refilled after its oldest events went, and letters whose case does
// not fold the way ASCII's does.
import assert from "node:assert/strict";

import { test } from "vitest";

import { factsOf } from "../src/facts.ts";
import { holdsAll } from "../src/match.ts";
import type { Condition } from "../src/match.ts";
import { overviewOf } from "../src/overview.ts";
import { wideEventOf } from "../src/record.ts";
import { incoming, NOON, openStore, temporaryFile } from "./harness.ts";

const RULES = { neverStored: () => false, now: NOON };
const marked = (body: string, nanos?: number) => ({
  attributes: { "evlog.wide_event": true },
  body,
  ...(nanos === undefined ? {} : { timestamp_unix_nano: nanos }),
});

test("a time no id can hold is not believed: the event is stored as arriving now", (t) => {
  for (const body of [
    '{"timestamp":"1500-01-01T00:00:00Z"}',
    '{"timestamp":"0001-01-01T00:00:00Z"}',
    '{"timestamp":"+275000-01-01T00:00:00Z"}',
  ]) {
    const event = wideEventOf(marked(body), RULES);
    assert.equal(typeof event === "string" ? event : event.time, NOON, body);
  }
  // A record's own time out of range falls back to the event's.
  const fallback = wideEventOf(
    marked('{"timestamp":"2026-12-04T11:00:00Z"}', -5),
    RULES
  );
  assert.equal(
    typeof fallback === "string" ? fallback : fallback.time,
    NOON - 3_600_000
  );
  // And whatever arrives, the store stays readable.
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const oddest = wideEventOf(
    marked('{"timestamp":"1500-01-01T00:00:00Z","a":1}'),
    RULES
  );
  assert.ok(typeof oddest !== "string");
  store.writer.insert([oddest]);
  assert.equal(store.writer.span().newest, NOON);
  assert.equal(store.searchAll({ conditions: [], limit: 5 }).hits.length, 1);
  assert.equal(store.writer.removeOldest(10), 1);
});

/** An event with half a character pair in a field name and in two values. */
const odd = (n: number) =>
  incoming({ msg: ["\uD800", "\uDBFF"], n, "\uD800key": "v" }, NOON - n);

test("half a character pair in a name or a value is stored as SQLite gives it back", (t) => {
  const file = temporaryFile((remove) => {
    t.onTestFinished(remove);
  });
  const first = openStore(file);
  assert.deepEqual(first.writer.insert([odd(1)]), { duplicates: 0, stored: 1 });
  first.close();
  // After a restart the field is found again, not inserted a second time.
  const second = openStore(file);
  t.onTestFinished(second.close);
  assert.deepEqual(second.writer.insert([odd(2), odd(3)]), {
    duplicates: 0,
    stored: 2,
  });
  const fields = () =>
    overviewOf(second.db, { limit: 10, matching: "", values: 5 }).fields.map(
      ({ field, stored }) => [field, stored]
    );
  assert.deepEqual(fields(), [
    ["msg", 3],
    ["n", 3],
    ["�key", 3],
  ]);
  // Removing them leaves nothing behind.
  assert.equal(second.writer.removeOldest(10), 3);
  assert.deepEqual(fields(), []);
  assert.equal(second.db.prepare("SELECT count(*) AS n FROM tops").get()?.n, 0);
  assert.equal(
    second.db.prepare("SELECT count(*) AS n FROM facts").get()?.n,
    0
  );
});

test("a millisecond refilled after its oldest events were removed takes new ones without a clash", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  // 1025 events of one millisecond: the last spills into the next.
  store.writer.insert(
    Array.from({ length: 1025 }, (_, n) => incoming({ n }, NOON))
  );
  assert.equal(store.writer.removeOldest(250), 250);
  const more = [
    incoming({ n: "late-a" }, NOON),
    incoming({ n: "late-b" }, NOON),
    incoming({ n: "next" }, NOON + 1),
    incoming({ n: "before" }, NOON - 1),
  ];
  assert.deepEqual(store.writer.insert(more), { duplicates: 0, stored: 4 });
  assert.equal(store.writer.span().events, 779);
  assert.deepEqual(store.writer.insert(more), { duplicates: 4, stored: 0 });
  assert.equal(
    store.searchAll({ conditions: [], limit: 2000 }).hits.length,
    779
  );
});

test("no text check before parsing rejects an event the match accepts", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const long = `${"x".repeat(255)}😀 and the rest of a long value`;
  const values = [
    "Kelvin",
    "İstanbul",
    "line\nΣ",
    "ΟΔΟΣ",
    "😀x",
    "MÜLLER straße",
    'quote " backslash \\ percent % underscore _',
    long,
    "\uD800lone",
    "plain kiosk",
  ];
  const events = values.map((value, index) =>
    incoming({ n: index, note: value }, NOON - (values.length - index) * 1000)
  );
  store.writer.insert(events);
  const needles = [
    "k",
    "K",
    "i",
    "I",
    "kiosk",
    "IST",
    "elvin",
    "σ",
    "Σ",
    "ς",
    "ος",
    "line",
    "\uDE00x",
    "😀x",
    "😀",
    "müller",
    "STRASSE",
    "straße",
    '"',
    "\\",
    "%",
    "_",
    "x".repeat(40),
    "rest of a long",
    "\uD800",
    "lone",
  ];
  const queries: [string, Condition[]][] = [
    ...needles.flatMap((text): [string, Condition[]][] => [
      [
        `any field contains ${JSON.stringify(text)}`,
        [{ kind: "contains", text }],
      ],
      [
        `note contains ${JSON.stringify(text)}`,
        [{ field: "note", kind: "contains", text }],
      ],
    ]),
    ...values.flatMap((value): [string, Condition[]][] => [
      [
        `any field equals ${JSON.stringify(value).slice(0, 40)}`,
        [{ kind: "equals", value }],
      ],
      // With a condition the index cannot lead, the events are read one by one.
      [
        `equals ${JSON.stringify(value).slice(0, 40)} among all`,
        [
          { field: "note", kind: "equals", value },
          { exists: true, field: "n", kind: "exists" },
        ],
      ],
    ]),
  ];
  let matched = 0;
  for (const [name, conditions] of queries) {
    const expected = events
      .filter(({ event }) => holdsAll(conditions, factsOf(event)))
      .map(({ event }) => event.n)
      .toReversed();
    // Read one by one: a second condition keeps the index from leading.
    const scanned = store.searchAll({
      conditions: [
        ...conditions,
        { exists: true, field: "note", kind: "exists" },
      ],
      limit: 100,
    });
    assert.deepEqual(
      scanned.hits.map(({ event }) => event.n),
      expected,
      name
    );
    const led = store.searchAll({ conditions, limit: 100 });
    assert.deepEqual(
      led.hits.map(({ event }) => event.n),
      expected,
      name
    );
    matched += expected.length;
  }
  // The fixture does match: these comparisons are not all of nothing with nothing.
  assert.ok(matched > 60, String(matched));
  const finds = (text: string) =>
    store
      .searchAll({ conditions: [{ kind: "contains", text }], limit: 100 })
      .hits.map(({ event }) => event.n);
  // The Kelvin sign lower-cases to k: found beside the words that hold a k.
  assert.deepEqual(finds("k"), [9, 6, 0]);
  assert.deepEqual(finds("σ"), [3, 2]);
});
