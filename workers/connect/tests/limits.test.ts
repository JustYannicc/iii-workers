import assert from "node:assert/strict";

import { test } from "vitest";

import { observations, retryTime } from "../src/limit-observations.ts";
import type { Said } from "../src/limit-readings.ts";

const now = Date.UTC(2026, 0, 1);
const record = {
  account: "main",
  account_id: "first",
  service: "suite",
  key_revision: "old",
  connected_at: new Date(now).toISOString(),
};
const refusal = { status: 429, headers: { "retry-after": "90" } };
const ok = { status: 200, headers: {} };

test("Retry-After may be seconds or an HTTP date, never a guessed duration", () => {
  assert.equal(retryTime("90", now), now + 90_000);
  assert.equal(retryTime("Thu, 01 Jan 2026 00:01:30 GMT", now), now + 90_000);
  for (const value of [
    undefined,
    "-1",
    "a minute",
    "1.5",
    "Wed, 31 Feb 2027 12:00:00 GMT",
  ]) {
    assert.equal(retryTime(value, now), undefined);
  }
});

test("a past, immediate or implausible retry keeps the refusal without a deadline", () => {
  const cache = observations();
  for (const value of [
    "0",
    "Wed, 31 Dec 2025 23:59:59 GMT",
    "999999999",
    "Sat, 01 Jan 2050 00:00:00 GMT",
  ]) {
    cache.recordAnswer(
      record,
      "mail",
      { status: 429, headers: { "retry-after": value } },
      now
    );
    assert.deepEqual(cache.read(record, "mail", now)?.refusal, {
      refused_at: now,
    });
  }
  cache.recordAnswer(record, "mail", refusal, now);
  cache.recordAnswer(
    record,
    "mail",
    { status: 429, headers: { "retry-after": "5" } },
    now + 1
  );
  assert.equal(
    cache.read(record, "mail", now + 1)?.refusal?.retry_at,
    now + 5001
  );
});

test("refusals follow the account through a rename but stay off sibling services and replacement keys", () => {
  const cache = observations();
  cache.recordAnswer(record, "mail", refusal, now);
  assert.equal(cache.read(record, "drive", now), undefined);
  assert.equal(
    cache.read({ ...record, account_id: "second" }, "mail", now),
    undefined
  );
  assert.equal(
    cache.read({ ...record, key_revision: "new" }, "mail", now),
    undefined
  );
  cache.recordAnswer(record, "mail", ok, now + 1);
  assert.deepEqual(
    cache.read({ ...record, account: "renamed" }, "mail", now + 1)?.refusal,
    { refused_at: now, retry_at: now + 90_000 }
  );
  assert.equal(cache.read(record, "mail", now + 90_000), undefined);
});

test("a rate refusal without a time clears on success and a 503 is not a rate refusal", () => {
  const cache = observations();
  cache.recordAnswer(record, "mail", { ...refusal, status: 503 }, now);
  assert.equal(cache.read(record, "mail", now), undefined);
  cache.recordAnswer(record, "mail", { status: 429, headers: {} }, now);
  assert.deepEqual(cache.read(record, "mail", now)?.refusal, {
    refused_at: now,
  });
  cache.recordAnswer(record, "mail", ok, now + 1);
  assert.equal(cache.read(record, "mail", now + 1)?.refusal, undefined);
});

/** What an answer's headers say. */
const said = (...readings: readonly Said["readings"][number][]) => [
  { from: "headers", readings },
];

const reading = (remaining: number, observed_at: number) =>
  ({
    limit: 100,
    name: "core",
    observed_at,
    remaining,
    unit: "requests",
  }) as const;

test("a re-linked key cannot pick up a late reading of the previous key", () => {
  const cache = observations();
  const changed = { ...record, key_revision: "new" };
  cache.recordReadings(changed, "search", said(reading(90, now)), now);
  cache.recordReadings(record, "search", said(reading(5, now + 1)), now + 1);
  assert.deepEqual(cache.read(changed, "search", now + 2)?.readings, [
    reading(90, now),
  ]);
});

test("a store replacement retires the balance and refusal even for late replies", () => {
  const cache = observations();
  const linked = { ...record, secret: "secret://SEARCH" };
  const old = cache.begin(linked);
  cache.recordReadings(old, "search", said(reading(9, now)), now);
  cache.recordAnswer(old, "search", refusal, now + 1);
  assert.equal(cache.forget("secret://OTHER"), false);
  assert.equal(cache.read(linked, "search", now + 2)?.readings.length, 1);
  assert.ok(cache.read(linked, "search", now + 2)?.refusal !== undefined);

  assert.equal(cache.forget(linked.secret), true);
  assert.equal(cache.read(linked, "search", now + 3), undefined);
  const fresh = cache.begin(linked);
  cache.recordReadings(fresh, "search", said(reading(80, now + 4)), now + 4);
  cache.recordReadings(old, "search", said(reading(1, now + 5)), now + 5);
  cache.recordAnswer(old, "search", refusal, now + 6);
  cache.recordAnswer(old, "search", { status: 402, headers: {} }, now + 7);
  assert.deepEqual(cache.read(linked, "search", now + 8), {
    readings: [reading(80, now + 4)],
    refusal: undefined,
  });
});

test("each limit keeps its latest reading, until it renews or a payment refusal retires them", () => {
  const cache = observations();
  const search = {
    ...reading(3, now),
    name: "search",
    resets_at: now + 60_000,
  };
  const minute = { ...search, every_seconds: 60, name: "minute" };
  cache.recordReadings(
    record,
    "code",
    said(reading(50, now), search, minute),
    now
  );
  cache.recordReadings(record, "code", said(reading(49, now + 1)), now + 1);
  assert.deepEqual(cache.read(record, "code", now + 2)?.readings, [
    reading(49, now + 1),
    search,
    minute,
  ]);
  // What is left is unknown once a limit renewed; what it is stays true where its window is known.
  assert.deepEqual(cache.read(record, "code", now + 60_000)?.readings, [
    reading(49, now + 1),
    {
      every_seconds: 60,
      limit: 100,
      name: "minute",
      observed_at: now,
      unit: "requests",
    },
  ]);
  cache.recordAnswer(record, "code", refusal, now + 60_000);
  cache.recordAnswer(
    record,
    "code",
    { status: 402, headers: {} },
    now + 60_001
  );
  const after = cache.read(record, "code", now + 60_002);
  assert.deepEqual(after?.readings, []);
  assert.equal(after?.refusal?.retry_at, now + 150_000);
});

test("what was used in one answer and the most there can be in another make what is left", () => {
  const cache = observations();
  const base = { name: "aliases", unit: "aliases" } as const;
  const used = (count: number, at: number) => ({
    from: "/stats aliases",
    readings: [{ ...base, observed_at: at, used: count }],
  });
  const cap = (at: number, limit?: number) => ({
    from: "/me aliases",
    readings: limit === undefined ? [] : [{ ...base, limit, observed_at: at }],
  });
  const now_ = (at: number) => cache.read(record, "mail", at)?.readings[0];
  cache.recordReadings(record, "mail", [used(9, now)], now);
  cache.recordReadings(record, "mail", [cap(now + 5, 10)], now + 5);
  // As fresh as the older half.
  assert.deepEqual(now_(now + 6), {
    ...base,
    limit: 10,
    observed_at: now,
    remaining: 1,
    used: 9,
  });
  // A paid plan has no cap: the answer that named it takes it back.
  cache.recordReadings(record, "mail", [cap(now + 7)], now + 7);
  cache.recordReadings(record, "mail", [used(312, now + 8)], now + 8);
  assert.deepEqual(now_(now + 9), { ...base, observed_at: now + 8, used: 312 });
});

test("a limit that renewed still says what it counts", () => {
  const cache = observations();
  const shared = {
    counts: "all_accounts",
    every_seconds: 60,
    limit: 100,
    name: "requests",
    observed_at: now,
    unit: "requests",
  } as const;
  cache.recordReadings(record, "host", said({ ...shared, remaining: 3 }), now);
  assert.deepEqual(cache.read(record, "host", now + 60_001)?.readings, [
    shared,
  ]);
});

test("of several limits under one name the scarcest stands until it renews", () => {
  const cache = observations();
  const kind = (limit: number, remaining: number, resets_at: number) =>
    ({
      counts: "one_kind",
      limit,
      name: "requests",
      observed_at: now,
      remaining,
      resets_at,
      unit: "requests",
    }) as const;
  const narrow = kind(100, 1, now + 60_000);
  const wide = kind(500, 499, now + 900_000);
  cache.recordReadings(record, "host", said(narrow), now);
  cache.recordReadings(record, "host", said(wide), now + 1);
  assert.deepEqual(cache.read(record, "host", now + 2)?.readings, [narrow]);
  cache.recordReadings(record, "host", said(wide), now + 60_000);
  assert.deepEqual(cache.read(record, "host", now + 60_001)?.readings, [wide]);
});
