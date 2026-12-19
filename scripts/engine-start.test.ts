import assert from "node:assert/strict";
import type { SpawnOptions } from "node:child_process";

import { test } from "vitest";

import { startIiiEngine } from "./engine-start.ts";

test("the engine spawn forces telemetry off even when the parent enabled it", () => {
  let options: SpawnOptions | undefined;
  const captureSpawn = (
    _command: string,
    _args: readonly string[],
    childOptions: SpawnOptions
  ) => {
    options = childOptions;
    throw new Error("spawn captured");
  };

  assert.throws(
    () =>
      startIiiEngine(
        "iii",
        ["compose", "--up"],
        { env: { III_TELEMETRY_ENABLED: "true" } },
        captureSpawn
      ),
    /spawn captured/u
  );
  assert.equal(options?.env?.III_TELEMETRY_ENABLED, "false");
});
