import assert from "node:assert/strict";

import { test } from "vitest";

import { observations, retryTime } from "../src/limit-observations.ts";
import { limitWords } from "../ui/src/limit-words.ts";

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
      now,
      false
    );
    assert.deepEqual(cache.read(record, "mail", now)?.refusal, {
      refused_at: now,
    });
  }
  cache.recordAnswer(record, "mail", refusal, now, false);
  cache.recordAnswer(
    record,
    "mail",
    { status: 429, headers: { "retry-after": "5" } },
    now + 1,
    false
  );
  assert.equal(
    cache.read(record, "mail", now + 1)?.refusal?.retry_at,
    now + 5001
  );
});

test("refusals follow the account through a rename but stay off sibling services and replacement keys", () => {
  const cache = observations();
  cache.recordAnswer(record, "mail", refusal, now, false);
  assert.equal(cache.read(record, "drive", now), undefined);
  assert.equal(
    cache.read({ ...record, account_id: "second" }, "mail", now),
    undefined
  );
  assert.equal(
    cache.read({ ...record, key_revision: "new" }, "mail", now),
    undefined
  );
  cache.recordAnswer(record, "mail", ok, now + 1, false);
  assert.deepEqual(
    cache.read({ ...record, account: "renamed" }, "mail", now + 1)?.refusal,
    { refused_at: now, retry_at: now + 90_000 }
  );
  assert.equal(cache.read(record, "mail", now + 90_000), undefined);
});

test("a rate refusal without a time clears on success and a 503 is not a rate refusal", () => {
  const cache = observations();
  cache.recordAnswer(record, "mail", { ...refusal, status: 503 }, now, false);
  assert.equal(cache.read(record, "mail", now), undefined);
  cache.recordAnswer(record, "mail", { status: 429, headers: {} }, now, false);
  assert.deepEqual(cache.read(record, "mail", now)?.refusal, {
    refused_at: now,
  });
  cache.recordAnswer(record, "mail", ok, now + 1, false);
  assert.equal(cache.read(record, "mail", now + 1)?.refusal, undefined);
});

test("a re-linked key cannot pick up a late reading of the previous key", () => {
  const cache = observations();
  const changed = { ...record, key_revision: "new" };
  const current = cache.recordAnswer(changed, "search", ok, now, true);
  const old = cache.recordAnswer(record, "search", ok, now + 1, true);
  assert.ok(current !== undefined && old !== undefined && current !== old);
  assert.equal(cache.read(changed, "search", now + 2)?.scope, current);
});

test("a store replacement retires the balance and refusal even for late replies", () => {
  const cache = observations();
  const linked = { ...record, secret: "secret://SEARCH" };
  const old = cache.begin(linked);
  const balance = cache.recordAnswer(old, "search", ok, now, true);
  assert.ok(balance !== undefined);
  cache.recordAnswer(old, "search", refusal, now + 1, false);
  assert.equal(cache.forget("secret://OTHER"), false);
  assert.equal(cache.read(linked, "search", now + 2)?.scope, balance);
  assert.ok(cache.read(linked, "search", now + 2)?.refusal !== undefined);

  assert.equal(cache.forget(linked.secret), true);
  assert.equal(cache.read(linked, "search", now + 3), undefined);
  const fresh = cache.begin(linked);
  const next = cache.recordAnswer(fresh, "search", ok, now + 4, true);
  assert.ok(next !== undefined && next !== balance);
  assert.equal(cache.recordAnswer(old, "search", ok, now + 5, true), undefined);
  cache.recordAnswer(old, "search", refusal, now + 6, false);
  cache.recordAnswer(
    old,
    "search",
    { status: 402, headers: {} },
    now + 7,
    false
  );
  const current = cache.read(linked, "search", now + 8);
  assert.equal(current?.scope, next);
  assert.equal(current?.refusal, undefined);
});

test("only the latest credit reply is visible and a payment refusal retires it", () => {
  const cache = observations();
  const first = cache.recordAnswer(record, "search", ok, now, true);
  const second = cache.recordAnswer(record, "search", ok, now + 1, true);
  assert.notEqual(first, second);
  assert.equal(cache.read(record, "search", now + 1)?.scope, second);
  cache.recordAnswer(record, "search", refusal, now + 2, false);
  cache.recordAnswer(
    record,
    "search",
    { status: 402, headers: {} },
    now + 3,
    false
  );
  const after = cache.read(record, "search", now + 4);
  assert.equal(after?.scope, undefined);
  assert.equal(after?.refusal?.retry_at, now + 90_002);
});

test("extra credits, unknown limits, a retry and a period ending while the page is open", () => {
  const base = {
    account: "main",
    service: "firecrawl",
    suite: "firecrawl",
    readings: [],
  };
  assert.equal(limitWords(base, now), undefined);
  const reading = {
    unit: "credits",
    remaining: 420,
    included: 3000,
    observed_at: now,
    period_end: now + 120_000,
  } as const;
  const entry = { ...base, readings: [reading] };
  const normal = limitWords(entry, now)?.text ?? "";
  assert.match(normal, /^420 of .* credits left/u);
  assert.match(normal, /Period ends/u);
  assert.doesNotMatch(normal, /resets/iu);
  assert.doesNotMatch(
    limitWords({ ...base, readings: [{ ...reading, remaining: 4000 }] }, now)
      ?.text ?? "",
    / of /u
  );
  assert.equal(limitWords(entry, now + 120_000), undefined);
  const held = { ...entry, refused_at: now, retry_at: now + 60_000 };
  assert.match(
    limitWords(held, now)?.text ?? "",
    /Too many requests.*Try again/u
  );
  assert.equal(limitWords(held, now + 60_000)?.text, normal);
  assert.match(
    limitWords({ ...base, refused_at: now }, now)?.text ?? "",
    /Retry time unknown/u
  );
});
