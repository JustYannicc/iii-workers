import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { test } from "vitest";

import { snapshot } from "../src/prices.ts";
import type { Cost } from "../src/prices.ts";

const price = { input: 0, output: 3 };
const aliases = JSON.stringify([
  { provider: "hosted", catalog: "sample" },
  { provider: "secondary", catalog: "sample" },
]);
type FixtureCost = Partial<Cost> & { unit?: string };
const entry = (id: string, model: string, cost: FixtureCost = price) => ({
  id,
  models: { [model]: { id: model, cost } },
});

test("native and alias prices use exact turn keys and hash the full response", () => {
  const provider = "p".repeat(128);
  const usable = ["a", "@org/name", "~alias", "v/m:2@rev", "m".repeat(192)];
  const models = Object.fromEntries(
    [...usable, "bad name", "m".repeat(193)].map((id) => [
      id,
      { id, cost: price },
    ])
  );
  const body = JSON.stringify(
    {
      sample: { id: "sample", models },
      [provider]: entry(provider, "one"),
      [`${provider}p`]: entry(`${provider}p`, "one"),
      "bad provider": entry("bad provider", "one"),
    },
    null,
    2
  );
  const expected = { [JSON.stringify([provider, "one"])]: price };
  for (const model of usable) {
    expected[JSON.stringify(["sample", model])] = price;
  }
  const hash = createHash("sha256").update(body).digest("hex");
  assert.deepEqual(snapshot(body), { hash, rates: expected });
  const mapped = { ...price, catalog: "sample" };
  for (const model of usable) {
    for (const alias of ["hosted", "secondary"]) {
      expected[JSON.stringify([alias, model])] = mapped;
    }
  }
  assert.deepEqual(snapshot(body, aliases), { hash, rates: expected });
});

test("a catalog needs at least one price a turn can use", () => {
  for (const [provider, model] of [
    ["bad provider", "one"],
    ["sample", "bad model"],
    ["p".repeat(129), "one"],
    ["sample", "m".repeat(193)],
  ] as const) {
    const body = JSON.stringify({ [provider]: entry(provider, model) });
    assert.throws(() => snapshot(body, aliases), /Empty price catalog/u);
  }
});

test("unsupported names cannot hide invalid prices, tiers or identities", () => {
  const tier = { ...price, tier: { type: "context" as const, size: 8 } };
  for (const [provider, model] of [
    ["bad provider", "one"],
    ["sample", "bad model"],
  ] as const) {
    for (const invalid of [
      entry(provider, model, { input: 1 }),
      entry(provider, model, { ...price, unit: "cents" }),
      entry(provider, model, { ...price, tiers: [tier, tier] }),
      entry("different", model),
      { id: provider, models: { [model]: { id: "different", cost: price } } },
    ]) {
      const body = JSON.stringify({
        valid: entry("valid", "one"),
        [provider]: invalid,
      });
      assert.throws(() => snapshot(body, aliases));
    }
  }
});
