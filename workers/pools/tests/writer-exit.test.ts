import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { beforeAll, test } from "vitest";

const cases = [
  ["lease", "WriterLeaseUnavailable: acquire timeout"],
  ["startup", "TeamUnavailable:"],
] as const;
const forcedStops = ["force-stop", "fault-then-force-stop"] as const;
const deadlines = [
  ["freshness", 82],
  ["shutdown", 83],
] as const;
const results = new Map<string, ReturnType<typeof spawnSync>>();
beforeAll(() => {
  for (const [action] of cases) {
    results.set(
      action,
      spawnSync(
        process.execPath,
        [path.join(import.meta.dirname, "writer-startup-exit.ts"), action],
        { env: {}, encoding: "utf-8", timeout: 10_000 }
      )
    );
  }
  for (const action of [...deadlines.map(([name]) => name), ...forcedStops]) {
    results.set(
      action,
      spawnSync(
        process.execPath,
        [path.join(import.meta.dirname, "signal-exit.ts"), action],
        { env: { POOL_DRAIN_MS: "1" }, encoding: "utf-8", timeout: 10_000 }
      )
    );
  }
});

test.each(forcedStops)(
  "a second signal during %s cuts the drain short with exit 130",
  (action) => {
    assert.equal(results.get(action)?.status, 130);
  }
);

test.each(deadlines)(
  "the earlier %s deadline keeps exit %i even with a latched fault",
  (action, expected) => {
    assert.equal(results.get(action)?.status, expected);
  }
);

test.each(cases)(
  "a %s failure without a latched fault keeps exit 1",
  (action, expected) => {
    const result = results.get(action);
    assert.ok(result);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.toString().trim(), expected);
    assert.equal(result.stdout, "");
  }
);
