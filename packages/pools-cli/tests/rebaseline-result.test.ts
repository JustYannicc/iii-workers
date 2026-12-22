import assert from "node:assert/strict";

import { test } from "vitest";

import { rebaselineResult } from "../src/rebaseline.ts";

const line = "Enrollment rebaseline refused.\n";
const denial = {
  status: 1,
  signal: null,
  stdout: Buffer.alloc(0),
  stderr: Buffer.from(line),
};

test("only an exact, timely refusal can establish that the baseline did not change", () => {
  assert.equal(rebaselineResult(denial, 29_999), "denied");
  const ambiguous = [
    { ...denial, status: 0 },
    { ...denial, status: 2 },
    { ...denial, status: null },
    { ...denial, signal: "SIGTERM" as const },
    { ...denial, error: new Error("private detail") },
    { ...denial, stdout: denial.stderr, stderr: denial.stdout },
    { ...denial, stdout: Buffer.from("extra") },
    ...[
      "",
      line.slice(0, -1),
      line.replace("\n", "\r\n"),
      `\uFEFF${line}`,
      line + line,
      `${line}private detail`,
      "rebaseline-enrollment failed. Check the private files, database role and prerequisites.\n",
    ].map((text) => ({ ...denial, stderr: Buffer.from(text) })),
  ];
  for (const reply of ambiguous) {
    assert.throws(() => rebaselineResult(reply, 0), /outcome is unknown/u);
  }
});

test("late or timed-out children cannot confirm any outcome", () => {
  for (const reply of [
    denial,
    { ...denial, stderr: Buffer.from("Enrollment is already verified.\n") },
    {
      ...denial,
      status: 0,
      stdout: Buffer.from("rebaseline-enrollment complete\n"),
      stderr: Buffer.alloc(0),
    },
  ]) {
    assert.throws(() => rebaselineResult(reply, 30_000), /outcome is unknown/u);
    assert.throws(
      () => rebaselineResult({ ...reply, error: new Error("ETIMEDOUT") }, 0),
      /outcome is unknown/u
    );
  }
});
