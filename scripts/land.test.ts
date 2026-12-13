import assert from "node:assert/strict";
import { test } from "node:test";

import { decide } from "./land.ts";
import type { Facts } from "./land.ts";

const TIP = "a".repeat(40);
const OLDER = "b".repeat(40);

const green: Facts = {
  changedSinceRun: [],
  checks: [
    { conclusion: "SUCCESS", name: "check", status: "COMPLETED" },
    { conclusion: "SKIPPED", name: "readme", status: "COMPLETED" },
    { context: "Vercel", state: "SUCCESS" },
  ],
  headContainsMain: true,
  isDraft: false,
  mainRun: { conclusion: "success", headSha: TIP, status: "completed" },
  mainTip: TIP,
};

const reasonsOf = (facts: Facts): readonly string[] => {
  const decision = decide(facts);
  return decision.land ? [] : decision.reasons;
};

await test("a pull request on main's tip, every check passed and main green, lands", () => {
  assert.deepEqual(decide(green), { land: true });
});

await test("a head without main's tip is told to rebase and push", () => {
  const reasons = reasonsOf({ ...green, headContainsMain: false });
  assert.deepEqual(reasons, [
    "its head does not contain main's tip aaaaaaaa: rebase on main and push",
  ]);
});

await test("a check still running or queued on the head refuses, naming it", () => {
  const reasons = reasonsOf({
    ...green,
    checks: [
      ...green.checks,
      { name: "test (1 of 4)", status: "IN_PROGRESS" },
      { name: "pack", status: "QUEUED" },
      { context: "preview", state: "PENDING" },
    ],
  });
  assert.deepEqual(reasons, [
    "checks still running on its head: test (1 of 4), pack, preview",
  ]);
});

await test("a check that failed, was cancelled or errored refuses, naming it", () => {
  const reasons = reasonsOf({
    ...green,
    checks: [
      ...green.checks,
      { conclusion: "FAILURE", name: "static", status: "COMPLETED" },
      { conclusion: "CANCELLED", name: "templates", status: "COMPLETED" },
      { context: "deploy", state: "ERROR" },
    ],
  });
  assert.deepEqual(reasons, [
    "checks that did not pass on its head: static, templates, deploy",
  ]);
});

await test("a head no check has reported on refuses", () => {
  assert.deepEqual(reasonsOf({ ...green, checks: [] }), [
    "no check has reported on its head yet: wait for CI",
  ]);
});

await test("a red, running, missing or stale CI run on main refuses", () => {
  assert.deepEqual(
    reasonsOf({
      ...green,
      mainRun: { conclusion: "failure", headSha: TIP, status: "completed" },
    }),
    ["main's CI run for aaaaaaaa ended failure: main is red, fix main first"]
  );
  assert.deepEqual(
    reasonsOf({
      ...green,
      mainRun: { conclusion: "", headSha: TIP, status: "in_progress" },
    }),
    ["main's CI run for aaaaaaaa is still running: wait for it"]
  );
  assert.deepEqual(reasonsOf({ ...green, mainRun: undefined }), [
    "main has no CI run: wait for one",
  ]);
  assert.deepEqual(
    reasonsOf({
      ...green,
      changedSinceRun: ["scripts/land.ts"],
      mainRun: { conclusion: "success", headSha: OLDER, status: "completed" },
    }),
    [
      "main's tip aaaaaaaa has no CI run yet (the newest is for bbbbbbbb, and more than the generated README changed since): wait for it",
    ]
  );
});

await test("a tip that only regenerated the README since main's newest run counts that run", () => {
  const behind: Facts = {
    ...green,
    mainRun: { conclusion: "success", headSha: OLDER, status: "completed" },
  };
  assert.deepEqual(decide({ ...behind, changedSinceRun: ["README.md"] }), {
    land: true,
  });
  assert.deepEqual(
    reasonsOf({ ...behind, changedSinceRun: ["README.md", "AGENTS.md"] }),
    [
      "main's tip aaaaaaaa has no CI run yet (the newest is for bbbbbbbb, and more than the generated README changed since): wait for it",
    ]
  );
  assert.deepEqual(
    reasonsOf({
      ...behind,
      changedSinceRun: ["README.md"],
      mainRun: { conclusion: "failure", headSha: OLDER, status: "completed" },
    }),
    ["main's CI run for bbbbbbbb ended failure: main is red, fix main first"]
  );
});

await test("a draft refuses, and every reason is given at once", () => {
  const reasons = reasonsOf({
    ...green,
    headContainsMain: false,
    isDraft: true,
  });
  assert.equal(reasons.length, 2);
  assert.match(reasons[0] ?? "", /draft/u);
  assert.match(reasons[1] ?? "", /rebase on main and push/u);
});
