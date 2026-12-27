import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Schema } from "effect";
import { test } from "vitest";
import { parse } from "yaml";

import { BY_HAND_CHECK } from "./land-decision.ts";
import type {
  Job,
  PrefixOutcome,
  PreviousTrain,
  Proof,
  Suspect,
  TrainSource,
  TrainVerdict,
} from "./lander-decision.ts";
import {
  afterConflict,
  BATCH_SIZE,
  batchOutcome,
  batchVerdict,
  SPLIT_SIZE,
  SPLIT_TRAIN,
  toProve,
  afterProof,
  ALL_GREEN,
  breaker,
  CALLS_AFTER_MERGES,
  CALLS_BEFORE_MERGES,
  CALLS_PER_MERGE,
  confirmsLanding,
  FINISH_TIMEOUT_MINUTES,
  finishDeadline,
  finishSettled,
  GH_TIMEOUT_MS,
  mayMergeAnother,
  mergeRefusal,
  nextTrainSize,
  parseSplitNote,
  prefixLabel,
  prefixOutcomes,
  previousTrain,
  pullRef,
  pushAnswer,
  refusalPasses,
  rehearsalSkipped,
  SETUP_MINUTES,
  SMALL_TRAIN,
  SPARE_MINUTES,
  splitNote,
  stillSuspects,
  suspectsAfter,
  TRAIN_WHEN_UNREADABLE,
  takeTrain,
  trainBranch,
  trainSize,
  trainSources,
  trainVerdict,
  wantsSmallTrain,
} from "./lander-decision.ts";
import {
  UNMATCHED_TITLE,
  VERDICT_TITLE,
  verdictRecord,
} from "./lander-queue.ts";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const RUN = "https://github.com/owner/repo/actions/runs/1";

const proof = (overrides: Partial<Proof> = {}): Proof => ({
  ahead: [],
  base: BASE,
  baseNow: "main",
  head: HEAD,
  headNow: HEAD,
  mainNow: BASE,
  open: true,
  prefix: 1,
  proved: "success",
  queued: true,
  runUrl: RUN,
  ...overrides,
});

const job = (
  name: string,
  conclusion: string | null = "success",
  status = "completed"
): Job => ({ conclusion, name, status });

/** A prefix's jobs as GitHub lists them, all-green last; `green` is all-green's conclusion. */
const prefixJobs = (
  prefix: number,
  green: string | null = "success"
): Job[] => [
  job(`prefix-${prefix} / affected`),
  job(`prefix-${prefix} / test (1 of 2)`),
  job(`prefix-${prefix} / registry`, "skipped"),
  job(`prefix-${prefix} / ${BY_HAND_CHECK}`),
  job(`prefix-${prefix} / ${ALL_GREEN}`, green),
];

const outcomes = (jobs: readonly Job[], count: number, proved: string) =>
  prefixOutcomes(jobs, count, proved).outcomes;

test("it merges only when CI passed on the head it proved, onto the main it proved on", () => {
  assert.deepEqual(afterProof(proof()), { kind: "merge" });
  const merged = "d".repeat(40);
  assert.deepEqual(afterProof(proof({ base: merged, mainNow: merged })), {
    kind: "merge",
  });
  assert.equal(afterProof(proof({ mainNow: merged })).kind, "keep");
});

test("a failed or cancelled proof gets a verdict naming its prefix, the run and those ahead", () => {
  const failed = afterProof(
    proof({ ahead: [7, 8], prefix: 3, proved: "failure" })
  );
  assert.equal(failed.kind, "bounce");
  const reason = failed.kind === "bounce" ? failed.reason : "";
  assert.match(reason, /behind #7, #8/u);
  assert.match(
    reason,
    /`prefix-3` of https:\/\/github\.com\/owner\/repo\/actions\/runs\/1/u
  );
  const cancelled = afterProof(proof({ prefix: 2, proved: "cancelled" }));
  assert.match(
    cancelled.kind === "bounce" ? cancelled.reason : "",
    /ran out of time.*`prefix-2`/u
  );
});

test("a pull request no longer queued at the proved head is left alone, with no verdict", () => {
  assert.equal(afterProof(proof({ queued: false })).kind, "keep");
  assert.equal(afterProof(proof({ open: false })).kind, "keep");
  assert.equal(afterProof(proof({ headNow: "c".repeat(40) })).kind, "keep");
  assert.equal(
    afterProof(proof({ headNow: "c".repeat(40), proved: "failure" })).kind,
    "keep"
  );
  const moved = afterProof(proof({ baseNow: "release" }));
  assert.match(moved.kind === "bounce" ? moved.reason : "", /`release`/u);
});

test("each prefix of a run's train is proved on a branch of its own", () => {
  assert.equal(trainBranch("123", 1), "land-queue/train-123-1");
  assert.equal(trainBranch("123", 3), "land-queue/train-123-3");
  assert.equal(prefixLabel(2), "prefix-2");
});

test("a merge refused while main moved or GitHub failed stays queued; any other refusal gets a verdict", () => {
  assert.equal(
    refusalPasses(
      "gh: Base branch was modified. Review and try the merge again. (HTTP 405)"
    ),
    true
  );
  assert.equal(refusalPasses("gh: Server Error (HTTP 502)"), true);
  assert.equal(refusalPasses("gh: API rate limit exceeded (HTTP 403)"), true);
  assert.equal(
    refusalPasses("gh: Head branch was modified. (HTTP 409)"),
    false
  );
  assert.equal(
    refusalPasses('Put "https://api.github.com/x": net/http: TLS timeout'),
    true
  );
});

test("a refusal is said in a fixed phrase with GitHub's codes, never the remote's words", () => {
  const declined = pushAnswer(
    [
      "remote: error: GH013: Repository rule violations found for refs/heads/land-queue/train-1-2.",
      "remote: - GITHUB PUSH PROTECTION",
      "remote:   Secret found in path/to/@someone's file `like this`",
      "To https://github.com/owner/repo",
      " ! [remote rejected] 0123abc -> land-queue/train-1-2 (push declined: @someone was here)",
      "error: failed to push some refs to 'https://github.com/owner/repo'",
    ].join("\n")
  );
  assert.deepEqual(declined, {
    kind: "refused",
    reason: "GitHub declined the push (GH013)",
  });
  assert.deepEqual(
    pushAnswer(
      " ! [remote rejected] 0123abc -> land-queue/train-1-1 (pre-receive hook declined: anything)"
    ),
    { kind: "refused", reason: "GitHub declined the push" }
  );
  // Nothing GitHub decided: the pull request is passed over this time and the train goes on.
  assert.deepEqual(
    pushAnswer(
      "fatal: unable to access 'https://github.com/owner/repo/': Could not resolve host"
    ),
    { kind: "unreached" }
  );
  assert.equal(
    mergeRefusal("gh: Pull Request is not mergeable: @someone `x` (HTTP 405)"),
    "GitHub refused the merge (HTTP 405)"
  );
  assert.equal(mergeRefusal("no status at all"), "GitHub refused the merge");
});

test("a train takes the oldest ready pull requests in queue order, and reads no further once full", () => {
  const read: number[] = [];
  const train = takeTrain([1, 2, 3, 4, 5, 6, 7], (number: number) => {
    read.push(number);
    return number === 2 ? undefined : number;
  });
  assert.equal(BATCH_SIZE, 5);
  assert.deepEqual(train, [1, 3, 4, 5, 6]);
  assert.deepEqual(read, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(
    takeTrain([1, 2], () => {}),
    []
  );
});

test("a prefix passed only when its all-green succeeded and the matrix agrees", () => {
  const green = [...prefixJobs(1), ...prefixJobs(2), ...prefixJobs(3)];
  assert.deepEqual(outcomes(green, 3, "success"), [
    "passed",
    "passed",
    "passed",
  ]);
  // A job that failed makes all-green fail; a shard missing from the list says nothing on its own.
  const third = [
    ...prefixJobs(1),
    ...prefixJobs(2),
    ...prefixJobs(3, "failure").filter((each) => !each.name.includes("test")),
  ];
  assert.deepEqual(outcomes(third, 3, "failure"), [
    "passed",
    "passed",
    "failed",
  ]);
  // A job that ran out of time ends all-green as a failure, read as cancelled.
  const timedOut = [
    ...prefixJobs(1),
    job("prefix-2 / static", "timed_out"),
    job(`prefix-2 / ${BY_HAND_CHECK}`),
    job(`prefix-2 / ${ALL_GREEN}`, "failure"),
  ];
  assert.deepEqual(outcomes(timedOut, 2, "failure"), ["passed", "cancelled"]);
});

test("a red by-hand job fails its prefix even when all-green succeeded", () => {
  const jobs = [...prefixJobs(1), ...prefixJobs(2)].map((each) =>
    each.name === `prefix-1 / ${BY_HAND_CHECK}`
      ? { ...each, conclusion: "failure" }
      : each
  );
  const reading = prefixOutcomes(jobs, 2, "failure");
  assert.deepEqual(reading.outcomes, ["failed", "passed"]);
  assert.equal(trainVerdict(reading.outcomes).merge, 0);
});

test("a missing by-hand job keeps its prefix unknown, even when the matrix says success", () => {
  const reading = prefixOutcomes(
    prefixJobs(1).filter((each) => each.name !== `prefix-1 / ${BY_HAND_CHECK}`),
    1,
    "success"
  );
  assert.deepEqual(reading.outcomes, ["unknown"]);
  assert.match(reading.unknown.join(" "), /by-hand is missing/u);
});

test("an all-green missing, unfinished or listed twice leaves its prefix unknown, never passed", () => {
  const missing = [
    ...prefixJobs(1),
    ...prefixJobs(2).filter((each) => !each.name.endsWith(ALL_GREEN)),
  ];
  const reading = prefixOutcomes(missing, 2, "failure");
  assert.deepEqual(reading.outcomes, ["passed", "unknown"]);
  assert.match(reading.unknown.join(" "), /prefix-2/u);
  const running = [
    ...prefixJobs(1),
    job(`prefix-2 / ${ALL_GREEN}`, null, "in_progress"),
  ];
  assert.deepEqual(outcomes(running, 2, "failure"), ["passed", "unknown"]);
  const twice = [
    ...prefixJobs(1),
    ...prefixJobs(2),
    job(`prefix-2 / ${ALL_GREEN}`),
  ];
  assert.deepEqual(outcomes(twice, 2, "failure"), ["passed", "unknown"]);
  // Only the exact name counts: a nested call's job of that name is not the prefix's own.
  const nested = [...prefixJobs(1), job(`prefix-2 / inner / ${ALL_GREEN}`)];
  assert.deepEqual(outcomes(nested, 2, "failure"), ["passed", "unknown"]);
});

test("where the matrix and the prefixes disagree, every prefix is unknown", () => {
  const failing = [...prefixJobs(1), ...prefixJobs(2, "failure")];
  assert.deepEqual(outcomes(failing, 2, "success"), ["unknown", "unknown"]);
  const green = [...prefixJobs(1), ...prefixJobs(2)];
  assert.deepEqual(outcomes(green, 2, "failure"), ["unknown", "unknown"]);
  assert.deepEqual(outcomes(green, 2, "cancelled"), ["unknown", "unknown"]);
  // A longer train never falls back on the matrix alone.
  assert.deepEqual(outcomes([], 2, "success"), ["unknown", "unknown"]);
  assert.deepEqual(outcomes([], 3, "failure"), [
    "unknown",
    "unknown",
    "unknown",
  ]);
});

test("a train of one, and only that, may pass on the matrix when its all-green cannot be read", () => {
  const hand = job(`prefix-1 / ${BY_HAND_CHECK}`);
  assert.deepEqual(outcomes([hand], 1, "success"), ["passed"]);
  assert.deepEqual(outcomes([hand], 1, "failure"), ["failed"]);
  assert.deepEqual(outcomes([hand], 1, "cancelled"), ["cancelled"]);
  assert.deepEqual(outcomes([], 1, "success"), ["unknown"]);
  assert.deepEqual(outcomes([], 1, "skipped"), ["unknown"]);
  // Any failure listed for it wins over the matrix.
  assert.deepEqual(
    outcomes([job("prefix-1 / static", "failure"), hand], 1, "success"),
    ["failed"]
  );
  // Its all-green, when listed, decides as for a longer train.
  assert.deepEqual(outcomes(prefixJobs(1), 1, "success"), ["passed"]);
  assert.deepEqual(outcomes(prefixJobs(1, "failure"), 1, "failure"), [
    "failed",
  ]);
  assert.deepEqual(outcomes(prefixJobs(1), 1, "failure"), ["unknown"]);
});

const CiJob = Schema.Struct({
  env: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  if: Schema.optional(Schema.String),
  needs: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
  steps: Schema.optional(
    Schema.Array(
      Schema.Struct({
        "continue-on-error": Schema.optional(Schema.Json),
        id: Schema.optional(Schema.String),
        if: Schema.optional(Schema.String),
        name: Schema.optional(Schema.String),
        run: Schema.optional(Schema.String),
        uses: Schema.optional(Schema.String),
        with: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
        "working-directory": Schema.optional(Schema.String),
      })
    )
  ),
});

const ciJobs = () =>
  Schema.decodeUnknownSync(
    Schema.Struct({ jobs: Schema.Record(Schema.String, CiJob) })
  )(parse(readFileSync(".github/workflows/ci.yml", "utf-8"))).jobs;

test("ci.yml's all-green needs every job except by-hand, always runs, and permits only intentional skips", () => {
  const jobs = ciJobs();
  const green = jobs[ALL_GREEN];
  assert.ok(green !== undefined, "ci.yml has an all-green job");
  assert.equal(green.if, "always()");
  // `needs:` is one job or a list of them.
  const needs = [green.needs ?? []].flat();
  assert.ok(jobs[BY_HAND_CHECK] !== undefined, "ci.yml has a by-hand job");
  const others = Object.keys(jobs).filter(
    (id) => id !== ALL_GREEN && id !== BY_HAND_CHECK
  );
  assert.deepEqual(needs.toSorted(), others.toSorted());
  assert.ok(!needs.includes(BY_HAND_CHECK), "all-green excludes by-hand");
  const text = readFileSync(".github/workflows/ci.yml", "utf-8");
  const maySkip = [
    ...text.matchAll(/MAY_SKIP: \$\{\{ .*'(?<names>[\w -]+)' \|\| ''/gu),
  ].flatMap((match) => (match.groups?.names ?? "").split(" "));
  assert.deepEqual(maySkip, ["registry", "arm-release"]);
  for (const name of maySkip) {
    assert.ok(
      jobs[name]?.if !== undefined,
      `${name} skips only by its own if:`
    );
  }
});

test("a release rehearsal that was skipped is told apart from one that passed", () => {
  const rehearse = (conclusion: string) => [
    ...prefixJobs(1),
    job("prefix-1 / arm-release / rehearse", conclusion),
  ];
  assert.equal(rehearsalSkipped(rehearse("skipped"), 1), true);
  assert.equal(rehearsalSkipped(rehearse("success"), 1), false);
  // The names are the workflows' own.
  assert.ok(ciJobs()["arm-release"] !== undefined);
  assert.match(
    readFileSync(".github/workflows/release-linux.yml", "utf-8"),
    /^ {2}rehearse:$/mu
  );
  // Another prefix's says nothing about this one, and one that asked for none has no such job.
  assert.equal(rehearsalSkipped(rehearse("skipped"), 2), false);
  assert.equal(rehearsalSkipped(prefixJobs(1), 1), false);
});

/** `inner` as a workflow's expression. */
const expression = (inner: string) => `\${{ ${inner} }}`;

test("ci.yml's by-hand job installs and runs the base branch's copy alone, on the change's commits", () => {
  const byHand = ciJobs()[BY_HAND_CHECK];
  const steps = byHand?.steps ?? [];
  assert.deepEqual(byHand?.env, {
    BASE: expression("github.base_ref || inputs.since || 'main'"),
  });
  const using = (action: string) =>
    steps.flatMap((step) =>
      step.uses?.startsWith(`${action}@`) === true ? [step.with] : []
    );
  assert.deepEqual(using("actions/checkout"), [
    {
      "fetch-depth": 0,
      path: "change",
      "persist-credentials": false,
      ref: expression("inputs.ref"),
    },
    {
      path: "base",
      "persist-credentials": false,
      ref: expression("steps.start.outputs.commit"),
    },
  ]);
  assert.deepEqual(using("pnpm/action-setup"), [
    { package_json_file: "base/package.json" },
  ]);
  assert.deepEqual(using("actions/setup-node"), [
    {
      "node-version-file": "base/.node-version",
      "package-manager-cache": false,
    },
  ]);
  // The base folder is checked out at the start step's commit, or not at all: that step has the id its
  // output is read by, nothing goes on after a failure but the four checks, and none hides one.
  assert.deepEqual(
    steps.flatMap((step) =>
      step.id === undefined ? [] : [[step.id, step.name]]
    ),
    [["start", "Find the commit the change starts from"]]
  );
  assert.ok(steps.every((step) => step["continue-on-error"] === undefined));
  assert.equal(steps.filter((step) => step.if !== undefined).length, 4);
  // Every command there is, and the folder it runs in: the start, the install, then both checks in both modes.
  const publicCheck =
    'node ../base/scripts/check-public.ts --since "refs/remotes/origin/$BASE"';
  const lintCheck =
    'node scripts/lint-counts.ts --since "refs/remotes/origin/$BASE"';
  assert.deepEqual(
    steps.flatMap((step) =>
      step.run === undefined ? [] : [[step["working-directory"], step.run]]
    ),
    [
      [
        "change",
        `echo "commit=$(git merge-base HEAD "refs/remotes/origin/$BASE")" | grep -E '^commit=[0-9a-f]{40}$' >> "$GITHUB_OUTPUT"`,
      ],
      [
        "base",
        "pnpm install --frozen-lockfile --ignore-scripts --reporter=default",
      ],
      ["change", `${publicCheck} --by-hand`],
      ["change", publicCheck],
      ["base", `${lintCheck} --by-hand --checkout ../change`],
      ["base", `${lintCheck} --checkout ../change`],
    ]
  );
});

test("ci.yml's by-hand job runs each of its checks whatever the ones before it found", () => {
  const checks = (ciJobs()[BY_HAND_CHECK]?.steps ?? []).filter(
    (step) => step.run?.startsWith("node ") === true
  );
  assert.equal(checks.length, 4);
  for (const check of checks) {
    assert.equal(check.if, "always()", check.name);
  }
});

test("land.yml names each prefix so its all-green reads `prefix-<n> / all-green`", () => {
  const land = Schema.decodeUnknownSync(
    Schema.Struct({
      jobs: Schema.Struct({
        finish: Schema.Struct({ "timeout-minutes": Schema.Int }),
        prove: Schema.Struct({ name: Schema.String, uses: Schema.String }),
      }),
    })
  )(parse(readFileSync(".github/workflows/land.yml", "utf-8")));
  assert.match(land.jobs.prove.name, /^prefix-\$\{\{ matrix\.prefix \}\}$/u);
  assert.equal(land.jobs.prove.uses, "./.github/workflows/ci.yml");
  assert.equal(land.jobs.finish["timeout-minutes"], FINISH_TIMEOUT_MINUTES);
});

const Permissions = Schema.Record(Schema.String, Schema.String);
const landJobs = () =>
  Schema.decodeUnknownSync(
    Schema.Struct({
      "run-name": Schema.String,
      concurrency: Schema.Struct({
        "cancel-in-progress": Schema.Boolean,
        group: Schema.String,
      }),
      jobs: Schema.Struct({
        finish: Schema.Struct({ permissions: Permissions }),
        pick: Schema.Struct({ if: Schema.String, permissions: Permissions }),
        unsaid: Schema.Struct({
          if: Schema.String,
          steps: Schema.Array(Schema.Struct({ run: Schema.String })),
        }),
      }),
    })
  )(parse(readFileSync(".github/workflows/land.yml", "utf-8")));

// A job after finish waits for a runner of its own while no other train can start.
test("nothing runs after finish on every landing, the README included", () => {
  const { jobs } = Schema.decodeUnknownSync(
    Schema.Struct({ jobs: Schema.Record(Schema.String, CiJob) })
  )(parse(readFileSync(".github/workflows/land.yml", "utf-8")));
  assert.deepEqual(Object.keys(jobs), ["pick", "prove", "finish", "unsaid"]);
  assert.match(
    jobs.finish?.steps?.at(-1)?.if ?? "",
    /steps\.finish\.outputs\.landed == 'true'/u
  );
});

// Reproduction: finish read a pull request's checks again before its verdict without the
// permission to, so the read failed and a failed prefix's verdict was never said.
test("finish may read checks and statuses, read only, as pick may", () => {
  const {
    jobs: { finish, pick },
  } = landJobs();
  for (const scope of ["checks", "statuses"]) {
    assert.equal(pick.permissions[scope], "read", `pick ${scope}`);
    assert.equal(finish.permissions[scope], "read", `finish ${scope}`);
  }
});

test("a cancelled or superseded Land run cannot start pick's API calls", () => {
  const land = landJobs();
  assert.match(
    land["run-name"],
    /^Land \$\{\{ github\.event\.workflow_run\.id \|\| github\.run_id \}\} attempt \$\{\{ github\.event\.workflow_run\.run_attempt \|\| github\.run_attempt \}\}$/u
  );
  assert.equal(land.concurrency.group, "land");
  assert.equal(land.concurrency["cancel-in-progress"], false);
  assert.match(
    land.jobs.pick.if,
    /!cancelled\(\) && github\.ref == 'refs\/heads\/main'/u
  );
});

// Reproduction: when the comment that what landed is not the tree CI passed could not be posted,
// nothing said so. It is now an annotation of its own title, never read back as a verdict, and
// fails the run through the `unsaid` job, as an unsaid verdict does.
test("a landing note that could not be posted is an annotation that fails the run", () => {
  assert.equal(verdictRecord(false), "annotation");
  assert.doesNotMatch(UNMATCHED_TITLE, /[:,]/u);
  assert.notEqual(UNMATCHED_TITLE, VERDICT_TITLE);
  const {
    jobs: { unsaid },
  } = landJobs();
  assert.match(unsaid.if, /needs\.finish\.outputs\.unsaid == 'true'/u);
  assert.match(unsaid.if, /needs\.pick\.outputs\.unsaid == 'true'/u);
  assert.match(unsaid.steps.at(-1)?.run ?? "", /exit 1/u);
});

test("finish's timeout covers two merges at every call's limit, and it stops merging when time runs short", () => {
  const minutes =
    SETUP_MINUTES +
    ((CALLS_BEFORE_MERGES + 2 * CALLS_PER_MERGE + CALLS_AFTER_MERGES) *
      GH_TIMEOUT_MS) /
      60_000 +
    SPARE_MINUTES;
  assert.ok(minutes <= FINISH_TIMEOUT_MINUTES, `${minutes} minutes`);
  const started = Date.parse("2026-12-15T10:00:00Z");
  const deadline = finishDeadline(started);
  assert.equal(
    deadline - started,
    (FINISH_TIMEOUT_MINUTES - SPARE_MINUTES) * 60_000
  );
  const oneMore = (CALLS_PER_MERGE + CALLS_AFTER_MERGES) * GH_TIMEOUT_MS;
  assert.equal(mayMergeAnother(started, deadline), true);
  assert.equal(mayMergeAnother(deadline - oneMore, deadline), true);
  assert.equal(mayMergeAnother(deadline - oneMore + 1, deadline), false);
  assert.equal(mayMergeAnother(deadline, deadline), false);
});

test("only a merge GitHub confirmed says landed; an uncertain one writes no README", () => {
  assert.equal(confirmsLanding({ kind: "merged", sha: HEAD }), true);
  assert.equal(confirmsLanding({ kind: "uncertain" }), false);
  assert.equal(
    confirmsLanding({ kind: "refused", message: "x (HTTP 405)" }),
    false
  );
  const land = readFileSync(".github/workflows/land.yml", "utf-8");
  assert.match(land, /steps\.finish\.outputs\.landed == 'true'/u);
});

test("the lander documents when old landing notes can be seen", () => {
  const instructions = readFileSync("docs/landing.md", "utf-8");
  assert.match(
    instructions,
    /A landing note older than six hours is reported as not retried only when a run that old is read for verdicts; with nothing queued, it is never seen\./u
  );
});

test("a train with an unknown prefix, or none known, makes the next run's train one", () => {
  assert.equal(wantsSmallTrain(["passed", "unknown"]), true);
  assert.equal(wantsSmallTrain(["passed", "failed"]), false);
  assert.equal(previousTrain(["", SMALL_TRAIN]), "small");
  assert.equal(
    previousTrain(["Process completed with exit code 1."]),
    "default"
  );
  // No finish settled in the runs read back: not known, so one.
  assert.equal(previousTrain(undefined), "unread");
  assert.equal(
    nextTrainSize("3", previousTrain(undefined)),
    TRAIN_WHEN_UNREADABLE
  );
  assert.equal(nextTrainSize(undefined, "small"), TRAIN_WHEN_UNREADABLE);
  assert.equal(nextTrainSize(undefined, "default"), BATCH_SIZE);
  assert.equal(nextTrainSize("2", "default"), 2);
  assert.equal(finishSettled("success"), true);
  assert.equal(finishSettled("failure"), true);
  assert.equal(finishSettled("skipped"), false);
  assert.equal(finishSettled(null), false);
  // A workflow command's title holds neither of the characters that end it.
  assert.doesNotMatch(SMALL_TRAIN, /[:,]/u);
  assert.doesNotMatch(VERDICT_TITLE, /[:,]/u);
});

test("CI runs once on a batch, and on each prefix only to split a red one", () => {
  const tops = ["a", "b", "c"];
  assert.deepEqual(toProve("m", tops, false), [
    { base: "m", onto: "m", prefix: 3, ref: "c" },
  ]);
  assert.deepEqual(toProve("m", tops, true), [
    { base: "m", onto: "m", prefix: 1, ref: "a" },
    { base: "m", onto: "a", prefix: 2, ref: "b" },
    { base: "m", onto: "b", prefix: 3, ref: "c" },
  ]);
  assert.equal(previousTrain([SPLIT_TRAIN]), "split");
  assert.equal(previousTrain([SPLIT_TRAIN, SMALL_TRAIN]), "small");
  assert.equal(nextTrainSize(undefined, "split"), SPLIT_SIZE);
  assert.equal(nextTrainSize("5", "split"), SPLIT_SIZE);
  assert.equal(nextTrainSize("2", "split"), 2);
  assert.doesNotMatch(SPLIT_TRAIN, /[:,]/u);
});

const pull = (number: number, digit = "a"): Suspect => ({
  head: digit.repeat(40),
  number,
});
const numbersOf = (pulls: readonly { readonly number: number }[]) =>
  pulls.map((each) => each.number);

test("the suspects of a red batch travel in its annotation, and one cut off names none", () => {
  const suspects = [pull(4), pull(5, "b")];
  const note = splitNote("CI was red on #4, #5 together", suspects);
  assert.deepEqual(parseSplitNote(note), suspects);
  for (const broken of [
    "",
    "CI was red on #4, #5 together",
    note.slice(0, -1),
    note.slice(0, -30),
    `${note} and more`,
    splitNote("none", []),
    note.replace('"number":4', '"number":"4"'),
    note.replace('"number":4', '"number":0'),
    note.replace("aaaa", "main"),
  ]) {
    assert.equal(parseSplitNote(broken), undefined, broken);
  }
});

test("a suspect stays one while queued at that head, or while GitHub does not say", () => {
  const before = [pull(1), pull(2), pull(3), pull(4)];
  // 2 has a new head, 3 is no longer queued (landed, closed, taken out, a verdict), 4 was not read.
  const still = stillSuspects(
    before,
    [pull(1), pull(2, "b"), pull(6)],
    new Set([4])
  );
  assert.deepEqual(numbersOf(still), [1, 4]);
});

test("a train leaves the suspects that neither landed nor got a verdict, and a red batch adds its own", () => {
  const three = [1, 2, 3].map((number) => pull(number));
  const left = (
    redBatch: readonly Suspect[],
    settled: readonly number[]
  ): readonly number[] =>
    numbersOf(suspectsAfter(three, redBatch, new Set(settled)));
  assert.deepEqual(left([], []), [1, 2, 3]);
  assert.deepEqual(left([], [1, 2]), [3]);
  assert.deepEqual(left([pull(8), pull(9)], [2]), [1, 3, 8, 9]);
  assert.deepEqual(left([], [1, 2, 3]), []);
});

test("while suspects are queued a train holds only them, and the rest goes on when none is ready", () => {
  const queued = [1, 2, 3, 4, 5, 6].map((number) => pull(number));
  const sources = (
    previous: PreviousTrain,
    suspects: readonly Suspect[] | undefined
  ) =>
    trainSources(previous, queued, suspects).map(
      ({ asks, from }) => `${asks}: ${numbersOf(from).join(" ")}`
    );
  assert.deepEqual(sources("split", [pull(5), pull(2), pull(9)]), [
    "split: 2 5",
    "default: 1 3 4 6",
  ]);
  assert.deepEqual(sources("small", [pull(5)]), [
    "small: 5",
    "small: 1 2 3 4 6",
  ]);
  assert.deepEqual(sources("split", queued), ["split: 1 2 3 4 5 6"]);
  // None left in the queue: an ordinary batch.
  assert.deepEqual(sources("split", []), ["default: 1 2 3 4 5 6"]);
  assert.deepEqual(sources("split", [pull(9)]), ["default: 1 2 3 4 5 6"]);
  // Not known which: the front three, never a full batch.
  assert.deepEqual(sources("split", undefined), ["split: 1 2 3 4 5 6"]);
  assert.deepEqual(sources("default", undefined), ["default: 1 2 3 4 5 6"]);
});

/**
 * The trains it takes to empty a queue of eight in which CI fails on what holds a culprit. Main moves
 * while the `overtaken` ones (0-based) are proved, so nothing of them lands.
 */
const trainsUntilEmpty = (
  culprits: ReadonlySet<number>,
  overtaken: ReadonlySet<number> = new Set()
): string[] => {
  let queued = [1, 2, 3, 4, 5, 6, 7, 8].map((number) => pull(number));
  let previous: PreviousTrain = "default";
  let suspects: readonly Suspect[] = [];
  const trains: string[] = [];
  while (queued.length > 0 && trains.length < 20) {
    const [source]: readonly TrainSource<Suspect>[] = trainSources(
      previous,
      queued,
      stillSuspects(suspects, queued, new Set())
    );
    assert.ok(source);
    const split: boolean = source.asks === "split";
    const train: readonly Suspect[] = source.from.slice(
      0,
      nextTrainSize(undefined, source.asks)
    );
    const moved = overtaken.has(trains.length);
    trains.push(`${split ? "split" : "batch"} ${numbersOf(train).join(" ")}`);
    const says = (count: number): PrefixOutcome =>
      train.slice(0, count).some((each) => culprits.has(each.number))
        ? "failed"
        : "passed";
    const alone: boolean = split || train.length === 1;
    const read: TrainVerdict = alone
      ? trainVerdict(train.map((_, index) => says(index + 1)))
      : batchVerdict(says(train.length), train.length);
    const landed = moved ? 0 : read.merge;
    const broke = breaker(read, landed);
    const settled = new Set(
      numbersOf(train.filter((_, index) => index < landed || index === broke))
    );
    queued = queued.filter((one) => !settled.has(one.number));
    suspects = suspectsAfter(
      suspects,
      !alone && read.merge === 0 ? train : [],
      settled
    );
    previous = suspects.length === 0 ? "default" : "split";
  }
  return trains;
};

test("what broke a batch is found by splitting that batch, and turns no second one red", () => {
  assert.deepEqual(trainsUntilEmpty(new Set([4])), [
    "batch 1 2 3 4 5",
    "split 1 2 3",
    "split 4 5",
    "split 5",
    "batch 6 7 8",
  ]);
  assert.deepEqual(trainsUntilEmpty(new Set([5])), [
    "batch 1 2 3 4 5",
    "split 1 2 3",
    "split 4 5",
    "batch 6 7 8",
  ]);
  // The worst of it, all five broken: each split still settles the one it starts with.
  assert.deepEqual(trainsUntilEmpty(new Set([1, 2, 3, 4, 5])), [
    "batch 1 2 3 4 5",
    "split 1 2 3",
    "split 2 3 4",
    "split 3 4 5",
    "split 4 5",
    "split 5",
    "batch 6 7 8",
  ]);
});

test("suspects that passed while main moved are proved again first, so none behind overtakes them", () => {
  assert.deepEqual(trainsUntilEmpty(new Set([2]), new Set([1])), [
    "batch 1 2 3 4 5",
    "split 1 2 3",
    "split 1 2 3",
    "split 3 4 5",
    "batch 6 7 8",
  ]);
  assert.deepEqual(trainsUntilEmpty(new Set([4]), new Set([1, 3])), [
    "batch 1 2 3 4 5",
    "split 1 2 3",
    "split 1 2 3",
    // The culprit alone broke its prefix with nothing ahead of it: main moving changes nothing.
    "split 4 5",
    "split 5",
    "batch 6 7 8",
  ]);
});

test("a batch lands whole when its one run passed, and names nobody when it did not", () => {
  const passed = batchOutcome(prefixJobs(5), 5, "success").outcomes;
  assert.deepEqual(passed, ["passed"]);
  assert.deepEqual(batchVerdict(passed[0], 5), { merge: 5 });
  const red = batchOutcome(prefixJobs(5, "failure"), 5, "failure").outcomes;
  assert.deepEqual(red, ["failed"]);
  assert.deepEqual(batchVerdict(red[0], 5), { merge: 0 });
  // Another run's jobs, or none, say nothing about it.
  assert.deepEqual(batchOutcome(prefixJobs(1), 5, "success").outcomes, [
    "unknown",
  ]);
  assert.deepEqual(batchVerdict("unknown", 5), { merge: 0 });
});

test("a run takes the train its dispatch asked for, else the default", () => {
  assert.equal(trainSize("1"), 1);
  assert.equal(trainSize("2"), 2);
  assert.equal(trainSize(undefined), BATCH_SIZE);
  for (const asked of ["0", "-1", "6", "1.5", "one", " 1x"]) {
    assert.equal(trainSize(asked), BATCH_SIZE, asked);
  }
});

test("the train merges its longest prefix that passed with every shorter one", () => {
  assert.deepEqual(trainVerdict(["passed", "passed", "passed"]), { merge: 3 });
  assert.deepEqual(trainVerdict(["passed", "failed", "passed"]), {
    merge: 1,
    next: { index: 1, outcome: "failed" },
  });
  assert.deepEqual(trainVerdict(["passed", "passed", "unknown"]), {
    merge: 2,
    next: { index: 2, outcome: "unknown" },
  });
  assert.deepEqual(trainVerdict([]), { merge: 0 });
});

test("the pull request that broke its prefix gets a verdict once every one ahead of it landed", () => {
  assert.equal(breaker(trainVerdict(["failed", "passed"]), 0), 0);
  assert.equal(breaker(trainVerdict(["passed", "failed", "failed"]), 1), 1);
  assert.equal(breaker(trainVerdict(["passed", "cancelled"]), 1), 1);
  // One ahead of it did not land (refused, or the time ran short): a stack that will not be main.
  assert.equal(breaker(trainVerdict(["passed", "failed"]), 0), undefined);
  assert.equal(breaker(trainVerdict(["passed", "passed"]), 2), undefined);
  assert.equal(breaker(trainVerdict(["passed", "unknown"]), 1), undefined);
});

test("a conflict with a pull request ahead in the train waits; only a conflict with main gets a verdict", () => {
  assert.equal(afterConflict(0, "conflict"), "bounce");
  assert.equal(afterConflict(1, "conflict"), "bounce");
  assert.equal(afterConflict(1, "clean"), "wait");
});

test("a log line never names #undefined", () => {
  assert.equal(pullRef(undefined), "a pull request of this train");
  assert.equal(pullRef(4), "#4");
});
