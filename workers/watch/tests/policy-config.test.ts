import assert from "node:assert/strict";

import type { JsonObject } from "effect/Schema";
import { test } from "vitest";

import { parseWatchConfig } from "../src/policy-config.ts";

const policy = {
  annualLimit: null,
  otherMonthlyUsd: 0,
  prices: [],
  weekStartsOn: 1,
  zone: "UTC",
};
const price = {
  fixedMonthlyUsd: 0,
  monthlyUsdPerAccount: null,
  priceAsOf: null,
  provider: "example",
};
const input = (value: JsonObject) =>
  JSON.stringify({ delivery: null, policy: value });

test("loads the file policy without requiring worker settings or current prices", () => {
  const text = input({
    ...policy,
    prices: [price, { ...price, provider: "other", priceAsOf: 0 }],
    weekStartsOn: 0,
    zone: "Europe/Paris",
  });
  assert.deepEqual(parseWatchConfig(` \uFEFF${text}\n`), JSON.parse(text));
  assert.deepEqual(parseWatchConfig(input(policy)), { delivery: null, policy });
});

test("keeps the monitor's JSON handling of duplicates and extra fields", () => {
  const text = input({ ...policy, extra: true }).replace(
    '"UTC"',
    '"Unknown/Zone","zone":"UTC"'
  );
  assert.deepEqual(parseWatchConfig(text), {
    delivery: null,
    policy: { ...policy, extra: true },
  });
});

test("refuses malformed JSON, enabled delivery, bad calendars and invalid costs", () => {
  for (const text of [
    "{",
    "null",
    JSON.stringify({ policy }),
    JSON.stringify({ delivery: false, policy }),
    JSON.stringify({ delivery: {}, policy }),
    JSON.stringify({ delivery: null, policy: { zone: "UTC" } }),
    input({ ...policy, zone: "Unknown/Zone" }),
    input({ ...policy, weekStartsOn: 7 }),
    input({ ...policy, annualLimit: -1 }),
    input({ ...policy, otherMonthlyUsd: "0" }),
    input({ ...policy, prices: [{ ...price, provider: "invalid name" }] }),
    input({ ...policy, prices: [{ ...price, priceAsOf: "2026-01-01" }] }),
    input({ ...policy, prices: [{ ...price, equivalentAccount: "" }] }),
  ]) {
    assert.equal(parseWatchConfig(text), null);
  }
});
