import assert from "node:assert/strict";

import { test } from "vitest";

import { GH_TIMEOUT_MS } from "./lander-decision.ts";
import {
  aboveComment,
  afterDissolve,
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

test("a dissolve counts only once GitHub no longer has the pull request in a stack", () => {
  assert.equal(afterDissolve(5, "").kind, "gone");
  // Regrouped since the queue was read: nothing against it, the next run dissolves that stack.
  assert.equal(afterDissolve(5, "6").kind, "wait");
  const still = afterDissolve(5, "5");
  assert.ok(still.kind === "refused");
  assert.match(still.reason, /still has it in stack 5/u);
});

test("the one above is told the exact rebase only when it holds the head that landed", () => {
  const exact = aboveComment(landed, { holdsLanded: true, number: 8 });
  assert.ok(exact.includes(`git rebase --onto origin/main ${landed.head}`));
  assert.ok(exact.includes("gh pr edit 8 --base main"));
  const earlier = aboveComment(landed, { holdsLanded: false, number: 8 });
  assert.ok(!earlier.includes(landed.head));
  assert.match(earlier, /an earlier push of #6/u);
  assert.ok(earlier.includes("git rebase --onto origin/main <that commit>"));
  // When GitHub did not say, neither is claimed.
  const unknown = aboveComment(landed, { holdsLanded: undefined, number: 8 });
  assert.ok(unknown.includes(`--onto origin/main ${landed.head}`));
  assert.match(unknown, /if it was built on an earlier push of #6/u);
});

test("giving main to what is above starts only while the lander's restart still fits", () => {
  assert.equal(mayRetarget(0, 6 * GH_TIMEOUT_MS), true);
  assert.equal(mayRetarget(1, 6 * GH_TIMEOUT_MS), false);
});
