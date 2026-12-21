import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

import { beforeAll, describe, test } from "vitest";

describe.runIf(process.platform !== "win32")(
  "Linux socket proof controls",
  () => {
    let status: number | null = null;
    beforeAll(() => {
      const result = spawnSync("python3", ["-IBS", "test_probes.py"], {
        cwd: import.meta.dirname,
        stdio: "pipe",
        timeout: 10_000,
      });
      ({ status } = result);
    });
    test("distinguishes a peer refusal from a failed connection", () => {
      assert.equal(status, 0);
    });
  }
);
