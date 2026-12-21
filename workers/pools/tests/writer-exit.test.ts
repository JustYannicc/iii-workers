import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { beforeAll, describe, test } from "vitest";

const cases = [
  ["lease", "WriterLeaseUnavailable: acquire timeout"],
  ["startup", "TeamUnavailable:"],
] as const;
const interruptions = [
  ["force-stop", 130],
  ["fault-then-force-stop", 130],
  ["freshness", 82],
  ["shutdown", 83],
] as const;

describe.each(interruptions)("%s", (action, expected) => {
  let result: ReturnType<typeof spawnSync>;
  beforeAll(() => {
    result = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "signal-exit.ts"), action],
      { env: { POOL_DRAIN_MS: "1" }, timeout: 10_000 }
    );
  });

  test("the earlier deadline or second signal determines the exit", () => {
    assert.equal(result.status, expected);
  });
});

describe.each(cases)("%s", (action, expected) => {
  let result: ReturnType<typeof spawnSync>;
  beforeAll(() => {
    result = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "writer-startup-exit.ts"), action],
      { env: {}, encoding: "utf-8", timeout: 10_000 }
    );
  });

  test("a failure without a latched fault keeps exit 1", () => {
    assert.equal(result.status, 1);
    assert.equal(result.stderr.toString().trim(), expected);
    assert.equal(result.stdout, "");
  });
});
