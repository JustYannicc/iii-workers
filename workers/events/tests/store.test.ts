import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { test } from "vitest";

import { idAt } from "../src/db.ts";
import { factsOf } from "../src/facts.ts";
import { holdsAll } from "../src/match.ts";
import type { Condition } from "../src/match.ts";
import { overviewOf } from "../src/overview.ts";
import { MAX_COUNTED_VALUES } from "../src/writer.ts";
import { incoming, NOON, openStore, temporaryFile } from "./harness.ts";

const FUNCTIONS = ["shop::buy", "shop::pay", "shop::ship", "shop::refund"];

/** A shop's events, one a second up to noon: deterministic, with rare and common values. */
const shopEvents = (count: number) =>
  Array.from({ length: count }, (_, index) => {
    const failed = index % 7 === 0;
    const event: Record<string, unknown> = {
      action: FUNCTIONS[index % 4],
      customer: { email: `user${index % 40}@example.com`, plan: index % 3 },
      durationMs: (index * 37) % 9000,
      iii: { function: FUNCTIONS[index % 4], worker: `shop-${index % 2}` },
      link: `https://shop.example.com/p/${index % 90}?ref=${index}`,
      order: { id: String(1000 + Math.floor(index / 2)), total: index / 4 },
      outcome: failed ? "failure" : "success",
      spanId: `span-${index}`,
      traceId: `trace-${Math.floor(index / 2)}`,
      ...(failed
        ? { error: { message: `Upstream TIMEOUT after ${index % 5}s` } }
        : {}),
    };
    return incoming(event, NOON - (count - index) * 1000);
  });

const QUERIES: Record<string, readonly Condition[]> = {
  "a field equals a rare value": [
    { field: "order.id", kind: "equals", value: "1042" },
  ],
  "a number in a range": [{ field: "durationMs", kind: "range", min: 8900 }],
  "a number in a range of a field with few values": [
    { field: "customer.plan", kind: "range", max: 1, min: 1 },
  ],
  "a number written as text is the number too": [
    { field: "customer.plan", kind: "equals", value: "2" },
  ],
  "a range and a common value": [
    { field: "durationMs", kind: "range", max: 4000, min: 100 },
    { field: "outcome", kind: "equals", value: "failure" },
  ],
  "any field contains, case ignored": [{ kind: "contains", text: "REF=77" }],
  "any field equals a value": [{ kind: "equals", value: "trace-21" }],
  "contains in a field with few values": [
    { field: "error.message", kind: "contains", text: "timeout after 3" },
  ],
  "contains in a field with many values": [
    { field: "link", kind: "contains", text: "/p/89?" },
  ],
  "everything, newest first": [],
  "has a field": [{ exists: true, field: "error", kind: "exists" }],
  "has no such field": [{ exists: false, field: "error", kind: "exists" }],
  "nothing matches": [{ field: "outcome", kind: "equals", value: "unknown" }],
  "three conditions": [
    { field: "outcome", kind: "equals", value: "failure" },
    { field: "iii.worker", kind: "equals", value: "shop-1" },
    { field: "customer.email", kind: "contains", text: "user1" },
  ],
  "two common values": [
    { field: "outcome", kind: "equals", value: "success" },
    { field: "iii.function", kind: "equals", value: "shop::pay" },
  ],
};

test("every search finds exactly the events a check of each event finds, newest first", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const events = shopEvents(1200);
  store.writer.insert(events);
  for (const [name, conditions] of Object.entries(QUERIES)) {
    const expected = events
      .filter(({ event }) => holdsAll(conditions, factsOf(event)))
      .map(({ event }) => event.spanId)
      .toReversed();
    const found = store.searchAll({ conditions, limit: 5000 });
    assert.deepEqual(
      found.hits.map(({ event }) => event.spanId),
      expected,
      name
    );
    assert.equal(found.next, undefined, name);
  }
  // The fixture exercises each way of searching: none of these may be vacuous.
  assert.equal(
    store.searchAll({ conditions: QUERIES["nothing matches"] ?? [], limit: 1 })
      .hits.length,
    0
  );
  for (const name of ["a number in a range", "three conditions"]) {
    assert.ok(
      store.searchAll({ conditions: QUERIES[name] ?? [], limit: 1 }).hits
        .length > 0,
      name
    );
  }
});

test("a time window bounds the search; a cursor continues it without gaps or repeats", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const events = shopEvents(600);
  store.writer.insert(events);
  const conditions: Condition[] = [
    { field: "outcome", kind: "equals", value: "success" },
  ];
  const window = { from: NOON - 400_000, to: NOON - 100_000 };
  const expected = events
    .filter(
      ({ event, time }) =>
        event.outcome === "success" && time >= window.from && time < window.to
    )
    .map(({ event }) => event.spanId)
    .toReversed();
  const pages: unknown[] = [];
  let before: number | undefined;
  let rounds = 0;
  do {
    const found = store.searchAll({ ...window, before, conditions, limit: 25 });
    pages.push(...found.hits.map(({ event }) => event.spanId));
    assert.equal(found.stopped, found.next === undefined ? undefined : "limit");
    before = found.next;
    rounds += 1;
  } while (before !== undefined && rounds < 100);
  assert.deepEqual(pages, expected);
  assert.ok(rounds > 5);
});

test("a search out of time returns what it has and where to go on", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  store.writer.insert(shopEvents(600));
  const conditions: Condition[] = [{ kind: "contains", text: "ref=3" }];
  const whole = store.searchAll({ conditions, limit: 1000 });
  let asked = 0;
  const first = store.searchAll({ conditions, limit: 1000 }, () => {
    asked += 1;
    return asked >= 3;
  });
  assert.equal(first.stopped, "time");
  assert.ok(first.next !== undefined);
  assert.ok(first.hits.length < whole.hits.length);
  const rest = store.searchAll({ before: first.next, conditions, limit: 1000 });
  assert.deepEqual(
    [...first.hits, ...rest.hits].map(({ id }) => id),
    whole.hits.map(({ id }) => id)
  );
});

test("an event stored twice is stored once, also across restarts and within one millisecond", (t) => {
  const file = temporaryFile((remove) => {
    t.onTestFinished(remove);
  });
  const first = openStore(file);
  const same = Array.from({ length: 30 }, (_, index) =>
    incoming({ n: index, traceId: "t" }, NOON)
  );
  assert.deepEqual(first.writer.insert(same), { duplicates: 0, stored: 30 });
  assert.deepEqual(first.writer.insert(same), { duplicates: 30, stored: 0 });
  first.close();
  const second = openStore(file);
  t.onTestFinished(second.close);
  assert.deepEqual(second.writer.insert(same), { duplicates: 30, stored: 0 });
  assert.equal(second.writer.span().events, 30);
  // Thirty events of one millisecond keep the order they arrived in.
  assert.deepEqual(
    second
      .searchAll({ conditions: [], limit: 100 })
      .hits.map(({ event }) => event.n),
    Array.from({ length: 30 }, (_, index) => 29 - index)
  );
});

test("more events in one millisecond than it holds spill into the next, none lost", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const burst = Array.from({ length: 1500 }, (_, index) =>
    incoming({ n: index }, NOON)
  );
  assert.equal(store.writer.insert(burst).stored, 1500);
  assert.equal(store.writer.insert(burst).duplicates, 1500);
  assert.equal(
    store.searchAll({ conditions: [], from: NOON, limit: 2000, to: NOON + 2 })
      .hits.length,
    1500
  );
});

test("removing the oldest takes their facts and counts with them", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const events = shopEvents(400);
  store.writer.insert(events);
  const before = store.writer.used();
  // Only events before the cutoff go, however many are asked for.
  assert.equal(store.writer.removeOldest(1000, NOON - 300_000), 100);
  assert.equal(store.writer.removeOldest(250), 250);
  assert.equal(store.writer.span().events, 50);
  assert.equal(store.writer.span().oldest, NOON - 50_000);
  assert.ok(store.writer.used() < before / 2);
  const kept = events.slice(350);
  const { fields } = overviewOf(store.db, {
    limit: 100,
    matching: "",
    values: 10,
  });
  const outcome = fields.find(({ field }) => field === "outcome");
  assert.equal(outcome?.stored, 50);
  assert.deepEqual(outcome?.values, [
    {
      events: kept.filter(({ event }) => event.outcome === "success").length,
      value: "success",
    },
    {
      events: kept.filter(({ event }) => event.outcome === "failure").length,
      value: "failure",
    },
  ]);
  // No fact of a removed event is left to propose it.
  const facts = store.db
    .prepare("SELECT count(*) AS n FROM facts WHERE event < ?")
    .get(idAt(NOON - 50_000));
  assert.equal(facts?.n, 0);
  assert.equal(store.writer.removeOldest(1000), 50);
  assert.deepEqual(
    overviewOf(store.db, { limit: 100, matching: "", values: 10 }).fields,
    []
  );
});

test("fields are listed most used first with their commonest values; an id is marked as having many", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  store.writer.insert(shopEvents(MAX_COUNTED_VALUES * 3));
  const all = overviewOf(store.db, { limit: 100, matching: "", values: 2 });
  assert.equal(all.more, false);
  const byName = new Map(all.fields.map((field) => [field.field, field]));
  assert.deepEqual(byName.get("iii.worker"), {
    example: "shop-1",
    field: "iii.worker",
    kind: "text",
    manyValues: false,
    stored: 1500,
    values: [
      { events: 750, value: "shop-0" },
      { events: 750, value: "shop-1" },
    ],
  });
  assert.deepEqual(byName.get("spanId"), {
    example: "span-1499",
    field: "spanId",
    kind: "text",
    manyValues: true,
    stored: 1500,
  });
  assert.equal(byName.get("durationMs")?.kind, "number");
  assert.equal(byName.get("error.message")?.stored, 215);
  const some = overviewOf(store.db, { limit: 1, matching: "ORDER", values: 0 });
  assert.equal(some.more, true);
  assert.equal(some.fields[0]?.field.startsWith("order."), true);
  assert.equal(some.fields[0]?.values, undefined);
});

test("a store of another version is refused, not rewritten", (t) => {
  const file = temporaryFile((remove) => {
    t.onTestFinished(remove);
  });
  const store = openStore(file);
  store.db.close();
  store.writer.insert([incoming({ a: 1 }, NOON)]);
  store.writer.close();
  const raw = new DatabaseSync(file);
  raw.exec("UPDATE meta SET value = 99 WHERE key = 'version'");
  raw.close();
  assert.throws(() => openStore(file), /version 99/u);
});
