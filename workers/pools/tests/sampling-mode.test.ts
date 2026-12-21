import assert from "node:assert/strict";

import { test } from "vitest";

import { samplingMode } from "../src/sampling-mode.ts";

test("only explicit intent can disable missing-capture alarms", () => {
  assert.equal(samplingMode({}), undefined);
  assert.equal(samplingMode({ POOLS_SAMPLING_MODE: "disabled" }), undefined);
  for (const mode of ["off", "snapshot_only", "expected"]) {
    const env = { POOLS_SAMPLING_MODE: mode };
    assert.equal(samplingMode(env), mode);
    for (const key of [
      "POOLS_EXPECTED_INVENTORY_FILE",
      "POOLS_SAMPLER_DATABASE_URL_FILE",
    ]) {
      for (const value of ["", "/missing"]) {
        assert.equal(samplingMode({ ...env, [key]: value }), "expected");
      }
    }
  }
});
