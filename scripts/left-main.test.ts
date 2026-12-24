import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Result } from "effect";
import { test } from "vitest";

import { leftMain } from "./left-main.ts";

const root = path.join(import.meta.dirname, "..");

test("where a branch left itself is its own commit", () => {
  const left = leftMain(root, "HEAD");
  assert.ok(Result.isSuccess(left));
  assert.match(left.success, /^[\da-f]{40}$/u);
});

test("git failing is a problem that says the fix, never an empty answer", ({
  onTestFinished,
}) => {
  const nowhere = mkdtempSync(path.join(tmpdir(), "left-main-"));
  onTestFinished(() => {
    rmSync(nowhere, { force: true, recursive: true });
  });
  for (const left of [
    // No such branch, and no repository at all.
    leftMain(root, "origin/no-such-branch"),
    leftMain(nowhere),
  ]) {
    assert.ok(Result.isFailure(left));
    assert.match(
      left.failure,
      /cannot say where this branch left .*Fix: git fetch/su
    );
  }
});
