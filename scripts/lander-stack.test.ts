import assert from "node:assert/strict";

import { test } from "vitest";

import { GH_TIMEOUT_MS } from "./lander-decision.ts";
import {
  aboveComment,
  dissolveFailure,
  mayHaveAbove,
  mayRetarget,
} from "./lander-stack.ts";
import type { Landed } from "./lander-stack.ts";

const landed: Landed = {
  branch: "lower",
  head: "a".repeat(40),
  number: 6,
  repository: "owner/repo",
  sha: "b".repeat(40),
};

test("a stack already gone is no refusal, and only a refusal that would repeat is one", () => {
  assert.equal(dissolveFailure("gh: Not Found (HTTP 404)").kind, "gone");
  for (const passing of ["HTTP 409", "HTTP 429", "HTTP 502", "timed out"]) {
    assert.equal(dissolveFailure(passing).kind, "wait", passing);
  }
  for (const status of ["403", "422"]) {
    const refused = dissolveFailure(`gh: secret words (HTTP ${status})`);
    assert.ok(refused.kind === "refused");
    assert.ok(refused.reason.includes(`HTTP ${status}`));
    assert.ok(!refused.reason.includes("secret words"));
  }
});

test("only a branch of this repository, never main, has pull requests opened on it", () => {
  assert.equal(mayHaveAbove(landed, "owner/repo"), true);
  assert.equal(
    mayHaveAbove({ ...landed, repository: "fork/repo" }, "owner/repo"),
    false
  );
  assert.equal(
    mayHaveAbove({ ...landed, branch: "main" }, "owner/repo"),
    false
  );
});

test("the one above is told its base and the exact rebase that drops what landed", () => {
  const said = aboveComment(landed, true);
  assert.ok(said.includes("This now merges into `main`."));
  assert.ok(said.includes(`git rebase --onto origin/main ${landed.head}`));
  assert.ok(aboveComment(landed, false).includes("GitHub did not take `main`"));
});

test("giving main to what is above starts only while the lander's restart still fits", () => {
  assert.equal(mayRetarget(0, 5 * GH_TIMEOUT_MS), true);
  assert.equal(mayRetarget(1, 5 * GH_TIMEOUT_MS), false);
});
