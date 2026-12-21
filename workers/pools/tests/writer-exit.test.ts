import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { beforeAll, describe, test } from "vitest";

const cases = [
  ["lease", "WriterLeaseUnavailable: acquire timeout", 73],
  ["create", "WriterLeaseUnavailable: create_lease_table denied", 73],
  ["fault-and-lease", "WriterLeaseUnavailable: acquire timeout", 81],
  ["startup", "TeamUnavailable:", 1],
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

describe.each(cases)("%s", (action, expected, code) => {
  let result: ReturnType<typeof spawnSync>;
  beforeAll(() => {
    result = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "writer-startup-exit.ts"), action],
      { env: {}, encoding: "utf-8", timeout: 10_000 }
    );
  });

  test("a typed lease refusal never overrides a recorded fault", () => {
    assert.equal(result.status, code);
    assert.equal(result.stderr.toString().trim(), expected);
    assert.equal(result.stdout, "");
  });
});
