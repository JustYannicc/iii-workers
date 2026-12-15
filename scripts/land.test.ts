import assert from "node:assert/strict";

import { test } from "vitest";

import type { Check } from "./land-decision.ts";
import { checkState } from "./land-decision.ts";

const green: readonly Check[] = [
  { conclusion: "SUCCESS", name: "check", status: "COMPLETED" },
  { conclusion: "SKIPPED", name: "readme", status: "COMPLETED" },
  { context: "Vercel", state: "SUCCESS" },
];

const text = (conclusion: string, completedAt: string): Check => ({
  completedAt,
  conclusion,
  name: "text",
  status: "COMPLETED",
});

test("passed, skipped by design and successful statuses all count as passed", () => {
  assert.deepEqual(checkState(green), {
    checks: green,
    failed: [],
    pending: [],
  });
});

test("a check still running or queued is pending, by name", () => {
  const state = checkState([
    ...green,
    { name: "static", status: "IN_PROGRESS" },
    { context: "deploy", state: "PENDING" },
  ]);
  assert.deepEqual(state.pending, ["static", "deploy"]);
  assert.deepEqual(state.failed, []);
});

test("a check that failed, was cancelled or errored did not pass, by name", () => {
  const state = checkState([
    ...green,
    {
      completedAt: "2026-12-13T10:00:00Z",
      conclusion: "FAILURE",
      name: "static",
      status: "COMPLETED",
    },
    {
      completedAt: "2026-12-13T10:00:00Z",
      conclusion: "CANCELLED",
      name: "pack",
      status: "COMPLETED",
    },
    { context: "deploy", state: "ERROR" },
  ]);
  assert.deepEqual(state.failed, ["static", "pack", "deploy"]);
});

test("a check that failed and then passed on the same head counts its newest run", () => {
  assert.deepEqual(
    checkState([
      ...green,
      text("SUCCESS", "2026-12-13T10:00:00Z"),
      text("FAILURE", "2026-12-13T10:05:00Z"),
      text("SUCCESS", "2026-12-13T10:09:00Z"),
    ]).failed,
    []
  );
  assert.deepEqual(
    checkState([
      ...green,
      text("SUCCESS", "2026-12-13T10:00:00Z"),
      text("FAILURE", "2026-12-13T10:05:00Z"),
    ]).failed,
    ["text"]
  );
});

test("a check re-running after it finished counts as still running", () => {
  const state = checkState([
    ...green,
    {
      completedAt: "2026-12-13T10:00:00Z",
      conclusion: "FAILURE",
      name: "static",
      status: "COMPLETED",
    },
    {
      name: "static",
      startedAt: "2026-12-13T10:01:00Z",
      status: "IN_PROGRESS",
    },
  ]);
  assert.deepEqual(state.pending, ["static"]);
  assert.deepEqual(state.failed, []);
});

test("a job left unexpanded by a cancelled run says nothing about the head", () => {
  const unexpanded: Check = {
    completedAt: "2026-12-13T10:00:00Z",
    conclusion: "CANCELLED",
    name: `test (\${{ matrix.shard }})`,
    status: "COMPLETED",
  };
  assert.deepEqual(checkState([...green, unexpanded]).failed, []);
  assert.equal(checkState([unexpanded]).checks.length, 0);
});
