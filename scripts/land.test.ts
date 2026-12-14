import assert from "node:assert/strict";

import { test } from "vitest";

import { decide } from "./land-decision.ts";
import type { Facts } from "./land-decision.ts";

const TIP = "a".repeat(40);
const OLDER = "b".repeat(40);
const RUN = 4_905_702;

const green: Facts = {
  changedSinceRun: [],
  checks: [
    { conclusion: "SUCCESS", name: "check", status: "COMPLETED" },
    { conclusion: "SKIPPED", name: "readme", status: "COMPLETED" },
    { context: "Vercel", state: "SUCCESS" },
  ],
  isDraft: false,
  mainRun: {
    conclusion: "success",
    databaseId: RUN,
    headSha: TIP,
    status: "completed",
  },
  mainTip: TIP,
  merged: { kind: "passed" },
  ontoRed: undefined,
  tipAgeMinutes: 1,
};

const redMain: Facts = {
  ...green,
  mainRun: {
    conclusion: "failure",
    databaseId: RUN,
    headSha: TIP,
    status: "completed",
  },
};

const reasonsOf = (facts: Facts): readonly string[] => {
  const decision = decide(facts);
  return decision.land ? [] : decision.reasons;
};

test("a head that rebases onto main and passes its gates there, checks green and main green, lands", () => {
  assert.deepEqual(decide(green), { land: true, ontoRed: undefined });
});

test("a head that does not rebase onto main cleanly is told which files conflict", () => {
  assert.deepEqual(
    reasonsOf({
      ...green,
      merged: {
        files: ["AGENTS.md", "workers/greeter/README.md"],
        kind: "conflict",
      },
    }),
    [
      "it does not rebase onto main's tip aaaaaaaa cleanly (AGENTS.md, workers/greeter/README.md): rebase on main, resolve, and push",
    ]
  );
});

test("a head that rebases cleanly but fails a gate on main's tip is told which", () => {
  assert.deepEqual(
    reasonsOf({
      ...green,
      merged: { gates: ["check:worker", "typecheck"], kind: "failed" },
    }),
    [
      "rebased onto main's tip aaaaaaaa, it fails check:worker, typecheck: rebase on main, fix, and push",
    ]
  );
});

test("a check still running or queued on the head refuses, naming it", () => {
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

test("a check that failed, was cancelled or errored refuses, naming it", () => {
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

test("a head no check has reported on refuses", () => {
  assert.deepEqual(reasonsOf({ ...green, checks: [] }), [
    "no check has reported on its head yet: wait for CI",
  ]);
});

test("a running, missing or stale CI run on main refuses", () => {
  assert.deepEqual(
    reasonsOf({
      ...green,
      mainRun: {
        conclusion: "",
        databaseId: RUN,
        headSha: TIP,
        status: "in_progress",
      },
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
      mainRun: {
        conclusion: "success",
        databaseId: RUN,
        headSha: OLDER,
        status: "completed",
      },
    }),
    [
      "main's tip aaaaaaaa has no CI run yet (the newest is for bbbbbbbb, and more than the generated README changed since): wait for it",
    ]
  );
});

test("a tip that only regenerated the README since main's newest run counts that run", () => {
  const behind: Facts = {
    ...green,
    mainRun: {
      conclusion: "success",
      databaseId: RUN,
      headSha: OLDER,
      status: "completed",
    },
  };
  assert.deepEqual(decide({ ...behind, changedSinceRun: ["README.md"] }), {
    land: true,
    ontoRed: undefined,
  });
  assert.equal(
    reasonsOf({ ...behind, changedSinceRun: ["README.md", "AGENTS.md"] })
      .length,
    1
  );
});

test("a red main refuses, and says how a fix for it lands", () => {
  assert.deepEqual(reasonsOf(redMain), [
    `main's CI run ${RUN} for aaaaaaaa ended failure: main is red; a pull request that fixes it lands with --onto-red ${RUN}`,
  ]);
});

test("a fix for a red main lands onto it when it names the red run and passes its gates", () => {
  assert.deepEqual(decide({ ...redMain, ontoRed: RUN }), {
    land: true,
    ontoRed: RUN,
  });
  assert.equal(
    reasonsOf({
      ...redMain,
      merged: { gates: ["check:worker"], kind: "failed" },
      ontoRed: RUN,
    }).length,
    1
  );
});

test("--onto-red refuses when it names another run or main is green", () => {
  assert.deepEqual(reasonsOf({ ...redMain, ontoRed: 7 }), [
    `--onto-red names run 7, but main's newest run is ${RUN} and ended failure: name main's red run, or leave the flag out`,
  ]);
  assert.deepEqual(reasonsOf({ ...green, ontoRed: RUN }), [
    `--onto-red names run ${RUN}, but main's newest run is ${RUN} and ended success: name main's red run, or leave the flag out`,
  ]);
});

test("a draft refuses, and every reason is given at once", () => {
  const reasons = reasonsOf({
    ...green,
    isDraft: true,
    merged: { files: ["AGENTS.md"], kind: "conflict" },
  });
  assert.equal(reasons.length, 2);
  assert.match(reasons[0] ?? "", /draft/u);
  assert.match(reasons[1] ?? "", /does not rebase onto main/u);
});

/** A completed run of the `text` check. */
const text = (conclusion: string, completedAt: string) => ({
  completedAt,
  conclusion,
  name: "text",
  status: "COMPLETED",
});

test("a check that failed and then passed on the same head counts its newest run", () => {
  const rerun = [
    text("SUCCESS", "2026-12-13T10:00:00Z"),
    text("FAILURE", "2026-12-13T10:05:00Z"),
    text("SUCCESS", "2026-12-13T10:09:00Z"),
  ];
  assert.deepEqual(decide({ ...green, checks: [...green.checks, ...rerun] }), {
    land: true,
    ontoRed: undefined,
  });
  assert.deepEqual(
    reasonsOf({
      ...green,
      checks: [
        ...green.checks,
        text("SUCCESS", "2026-12-13T10:00:00Z"),
        text("FAILURE", "2026-12-13T10:05:00Z"),
      ],
    }),
    ["checks that did not pass on its head: text"]
  );
});

test("a check re-running after it finished counts as still running", () => {
  assert.deepEqual(
    reasonsOf({
      ...green,
      checks: [
        ...green.checks,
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
      ],
    }),
    ["checks still running on its head: static"]
  );
});

test("a job left unexpanded by a cancelled run says nothing about the head", () => {
  const unexpanded = {
    completedAt: "2026-12-13T10:00:00Z",
    conclusion: "CANCELLED",
    name: `test (\${{ matrix.shard }})`,
    status: "COMPLETED",
  };
  assert.deepEqual(
    decide({ ...green, checks: [...green.checks, unexpanded] }),
    {
      land: true,
      ontoRed: undefined,
    }
  );
  assert.deepEqual(reasonsOf({ ...green, checks: [unexpanded] }), [
    "no check has reported on its head yet: wait for CI",
  ]);
});

test("a tip with no run for ten minutes says how to start one instead of waiting", () => {
  const behind: Facts = {
    ...green,
    changedSinceRun: ["scripts/land.ts"],
    mainRun: {
      conclusion: "success",
      databaseId: RUN,
      headSha: OLDER,
      status: "completed",
    },
  };
  const [early] = reasonsOf({ ...behind, tipAgeMinutes: 3 });
  assert.match(early ?? "", /has no CI run yet/u);
  const [late] = reasonsOf({ ...behind, tipAgeMinutes: 31 });
  assert.match(late ?? "", /no CI run for 31 minutes/u);
  assert.match(late ?? "", /git commit --allow-empty/u);
});
