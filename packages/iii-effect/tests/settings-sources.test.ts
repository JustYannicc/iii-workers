import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { overridePaths, settingsSources } from "../src/settings-sources.ts";

const schema = {
  properties: {
    enabled: { type: "boolean" },
    wait: { type: "integer" },
    labels: { type: "object", additionalProperties: { type: "string" } },
    list: { type: "array" },
    limits: {
      properties: {
        minimum: { type: "integer" },
        maximum: { type: "integer" },
      },
    },
  },
};

test("only declared settings of the selected container leave the definition", () => {
  const text = `
containers:
  second:
    config_override: {wait: 5}
  first:
    environment: {OTHER: example}
    config_override:
      enabled: false
      labels: {example: other}
      extra: ignored
      list: []
      limits: {maximum: 0}
`;
  assert.deepEqual(overridePaths(text, "first", schema), [
    ["enabled"],
    ["labels"],
    ["list"],
    ["limits", "maximum"],
  ]);
  assert.deepEqual(overridePaths(text, "second", schema), [["wait"]]);
});

test("absent overrides differ from an unavailable or malformed definition", async () => {
  assert.deepEqual(
    overridePaths("containers: {worker: {}}", "worker", schema),
    []
  );
  assert.equal(overridePaths("containers: {}", "worker", schema), null);
  assert.equal(overridePaths("containers: [", "worker", schema), null);
  assert.equal(
    await Effect.runPromise(
      settingsSources("worker", schema, "missing-compose-file")
    ),
    null
  );
  assert.deepEqual(
    await Effect.runPromise(settingsSources("worker", schema, "")),
    []
  );
});
