import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { beforeAll, test } from "vitest";

const cases = [
  ["lease", "WriterLeaseUnavailable: acquire timeout"],
  ["startup", "TeamUnavailable:"],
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
});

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
