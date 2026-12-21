import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { beforeAll, describe, test } from "vitest";

import { startupRefusal } from "../src/startup-refusal.ts";

test("the first typed startup refusal cannot be overwritten by a later cause", () => {
  const refusal = startupRefusal();
  refusal.report(72);
  refusal.report(78);
  assert.equal(refusal.exitCode(), 72);
});

test("unclassified and personal failures have no mapped status", () => {
  const refusal = startupRefusal();
  assert.equal(refusal.exitCode(), undefined);
});

describe.each([
  [1, 70, 70],
  [1, 71, 71],
  [1, 72, 72],
  [1, 73, 73],
  [1, 74, 74],
  [1, 75, 75],
  [1, 76, 76],
  [1, 77, 77],
  [1, 78, 78],
  [0, 74, 0],
  [81, 74, 81],
  [82, 74, 82],
  [83, 74, 83],
  [130, 74, 130],
  [1, 0, 1],
])("exit %i with refusal %i becomes %i", (status, reported, expected) => {
  let actual: number | null;
  let diagnostic: string;
  beforeAll(() => {
    const child = spawnSync(
      process.execPath,
      [
        path.join(import.meta.dirname, "startup-refusal-exit.ts"),
        String(status),
        String(reported),
      ],
      { encoding: "utf-8" }
    );
    actual = child.status;
    diagnostic = child.stderr;
  });
  test("preserves unrelated exits", () => {
    assert.equal(actual, expected, diagnostic);
  });
});
