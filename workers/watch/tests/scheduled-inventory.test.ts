import assert from "node:assert/strict";

import { test } from "vitest";

import { parseWatchConfig } from "../src/policy-config.ts";
import {
  inventoryAt,
  parseInventory,
  scopeOf,
} from "../src/scheduled-inventory.ts";
import { meteredExample } from "./metered-example.ts";

const {
  expected,
  readings: { now, provider },
} = meteredExample();
const policy = {
  annualLimit: null,
  otherMonthlyUsd: 0,
  prices: [],
  weekStartsOn: 0,
  zone: "UTC",
};
const scope = [provider, "second"];
const config = { delivery: null, policy, meteredProviders: scope };
const declared = {
  ...expected,
  aliases: ["a".repeat(64)],
  windows: expected.windows.map((w, i) => ({
    ...w,
    bucket: String(i).repeat(64),
  })),
};
const valid = {
  schema: "watch-inventory-v1",
  pool: "fixture",
  issuedAt: now,
  expiresAt: now + 120_000,
  effectiveFrom: now - 4_000_000,
  effectiveUntil: now + 180_000_000,
  declarations: [declared],
};
const decode = (text: string) =>
  parseInventory(scope, "fixture", Buffer.from(text), now);

test("an absent scope stays disabled and an invalid scope cannot opt out", () => {
  assert.deepEqual(
    parseWatchConfig(JSON.stringify({ delivery: null, policy })),
    { delivery: null, policy }
  );
  assert.deepEqual(parseWatchConfig(JSON.stringify(config)), config);
  for (const invalid of [
    [],
    null,
    "example",
    ["pool"],
    ["bad name"],
    [""],
    [provider, provider],
    Array.from({ length: 65 }, (_, i) => String(i)),
  ]) {
    assert.equal(
      parseWatchConfig(
        JSON.stringify({ ...config, meteredProviders: invalid })
      ),
      null
    );
  }
  assert.equal(
    parseWatchConfig(
      JSON.stringify(config).replace(
        '"meteredProviders":',
        '"meteredProviders":["other"],"meteredProviders":'
      )
    ),
    null
  );
  assert.equal(
    parseWatchConfig(
      JSON.stringify({
        ...config,
        policy: { ...policy, declarations: [declared] },
      })
    ),
    null
  );
});

test("independent scope survives a missing declaration and clock expiry", () => {
  const input = decode(JSON.stringify(valid));
  assert.deepEqual(scopeOf(input)?.get(provider), declared);
  assert.equal(scopeOf(input)?.get("second"), null);
  assert.equal(inventoryAt(input, [], now - 1)?.get(provider), null);
  assert.equal(inventoryAt(input, [], valid.expiresAt)?.get(provider), null);
  assert.deepEqual(
    inventoryAt(input, [], valid.expiresAt - 1)?.get(provider),
    declared
  );
  assert.equal(
    inventoryAt(input, [{ at: valid.effectiveFrom - 1, routes: [] }], now)?.get(
      provider
    ),
    null
  );
});

test("rejects wrong scope, ambiguous declarations and inapplicable time ranges", () => {
  for (const invalid of [
    { pool: "different" },
    { schema: "unknown" },
    { issuedAt: now + 1 },
    { expiresAt: now },
    { expiresAt: now + 120_001 },
    { effectiveFrom: now + 1 },
    { effectiveUntil: now + 48 * 3_600_000 },
    { extra: true },
    { declarations: [] },
    { declarations: [declared, declared] },
    { declarations: [declared, { ...declared, provider: "unexpected" }] },
  ]) {
    assert.equal(
      scopeOf(decode(JSON.stringify({ ...valid, ...invalid })))?.get(provider),
      null
    );
  }
  for (const invalid of [
    { aliases: ["raw"] },
    { aliases: [] },
    { aliases: [declared.aliases[0], declared.aliases[0]] },
    { complete: false },
    { windows: declared.windows.slice(0, 2) },
    { windows: declared.windows.map((w) => ({ ...w, bucket: "raw" })) },
    {
      windows: declared.windows.map((w) => ({
        ...w,
        limit: Number.MAX_SAFE_INTEGER + 1,
      })),
    },
    {
      windows: declared.windows.map((w) => ({
        ...w,
        schedule: { cadence: "calendar_day", timeZone: "bad/zone" },
      })),
    },
    { windows: declared.windows.map((w) => ({ ...w, limit: 0 })) },
    {
      windows: declared.windows.map((w) => ({ ...w, bucket: "f".repeat(64) })),
    },
  ]) {
    assert.equal(
      scopeOf(
        decode(
          JSON.stringify({
            ...valid,
            declarations: [{ ...declared, ...invalid }],
          })
        )
      )?.get(provider),
      null
    );
  }
  for (const text of [
    "{",
    JSON.stringify(valid).replace('"pool":', '"pool":"other","pool":'),
    JSON.stringify(valid).replace('"limit":720', '"limit":720.00000000000001'),
  ]) {
    assert.equal(scopeOf(decode(text))?.get(provider), null);
  }
});
