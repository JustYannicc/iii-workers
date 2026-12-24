import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Schema } from "effect";
import { claudeFamilies } from "pool-routing/claude-windows";
import { test } from "vitest";

import { claudeWindowApplies } from "../src/routing/claude-fallback.ts";

const windows = [
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_oauth_apps",
  "seven_day_cowork",
  "seven_day_fable",
] as const;

// Each bit says whether the corresponding reported window binds the family.
const masks = {
  opus: "1110110",
  sonnet: "1101110",
  fable: "1100111",
  other: "1100110",
  unknown: "1111111",
} as const;

// The proxy holds its own list, and this file, to the catalog it embeds.
const models = Schema.NonEmptyArray(Schema.String);
const families = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      opus: models,
      sonnet: models,
      fable: models,
      other: models,
      unknown: models,
    })
  )
)(
  readFileSync(
    new URL(
      "../../../examples/cliproxy/testdata/claude-models.json",
      import.meta.url
    ),
    "utf-8"
  )
);

test.each(["opus", "sonnet", "fable", "other", "unknown"] as const)(
  "every %s model keeps exactly the applicable limits",
  (family) => {
    for (const model of families[family]) {
      const actual = windows.map((name) =>
        Number(claudeWindowApplies(model, name))
      );
      assert.equal(actual.join(""), masks[family], model);
    }
  }
);

test("Gateway lists exactly the reviewed models", () => {
  const reviewed = new Map<string, string>();
  for (const family of ["opus", "sonnet", "fable", "other"] as const) {
    for (const model of families[family]) {
      reviewed.set(model, family);
    }
  }
  assert.deepEqual(new Map(claudeFamilies), reviewed);
});
