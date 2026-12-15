import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Schema } from "effect";
import { test } from "vitest";
import { parse } from "yaml";

import type { Check } from "./land-decision.ts";
import type { Candidate, Job, Proof, SeenComment } from "./lander-decision.ts";
import {
  afterConflict,
  afterProof,
  bounceInOrder,
  breaker,
  canWrite,
  CiWorkflow,
  COMMENT_GRACE_MS,
  finishSettled,
  jobPattern,
  nextTrainSize,
  parseJobName,
  prefixLabel,
  prefixOutcomes,
  previousTrain,
  pullRef,
  pushAnswer,
  queueComment,
  queuedHead,
  queueEntry,
  queueOrder,
  quoted,
  readiness,
  readinessRechecked,
  refusalPasses,
  requiredJobs,
  saysLanded,
  SMALL_TRAIN,
  TRAIN_SIZE,
  TRAIN_WHEN_UNREADABLE,
  takeTrain,
  trainBranch,
  trainSize,
  trainVerdict,
  wantsSmallTrain,
} from "./lander-decision.ts";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const RUN = "https://github.com/owner/repo/actions/runs/1";

const passed = (name: string): Check => ({
  completedAt: "2026-12-15T10:00:00Z",
  conclusion: "SUCCESS",
  name,
  status: "COMPLETED",
});

const candidate = (overrides: Partial<Candidate> = {}): Candidate => ({
  checks: [passed("static"), passed("check")],
  head: HEAD,
  isDraft: false,
  queued: { by: "writer", head: HEAD, kind: "by-writer" },
  ...overrides,
});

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

test("only someone who can write to the repository queues a pull request", () => {
  assert.equal(canWrite("admin"), true);
  assert.equal(canWrite("maintain"), true);
  assert.equal(canWrite("write"), true);
  assert.equal(canWrite("triage"), false);
  assert.equal(canWrite("read"), false);
  assert.equal(canWrite("none"), false);
  // A label with no queue comment from a writer is not a queue entry.
  assert.equal(
    readiness(candidate({ queued: { kind: "none", recent: false } })).kind,
    "bounce"
  );
});

test("a queue comment holds the exact head, and nothing else reads as one", () => {
  assert.equal(queuedHead(queueComment(HEAD)), HEAD);
  assert.equal(queuedHead(`${queueComment(HEAD)}\n`), HEAD);
  assert.equal(queuedHead(`${queueComment(HEAD)} please`), undefined);
  assert.equal(queuedHead("Queued to land at main."), undefined);
  assert.equal(queuedHead(`Queued to land at ${"A".repeat(40)}.`), undefined);
});

test("a head pushed after it was queued leaves the queue: an approval is for one head", () => {
  const moved = readiness(candidate({ head: "c".repeat(40) }));
  assert.equal(moved.kind, "bounce");
  assert.match(
    moved.kind === "bounce" ? moved.reason : "",
    /moved from aaaaaaaa to cccccccc/u
  );
});

test("a new label waits a while for its queue comment before it leaves the queue", () => {
  assert.equal(
    readiness(candidate({ queued: { kind: "none", recent: true } })).kind,
    "wait"
  );
});

test("a queue comment from before the label last came off no longer queues it", () => {
  const stale = readiness(candidate({ queued: { kind: "stale" } }));
  assert.equal(stale.kind, "bounce");
  assert.match(
    stale.kind === "bounce" ? stale.reason : "",
    /no longer counts/u
  );
});

test("when GitHub does not say who may write, it waits instead of bouncing", () => {
  assert.equal(
    readiness(candidate({ queued: { kind: "unknown" } })).kind,
    "wait"
  );
});

test("names from GitHub go into comments quoted, unable to mention anyone or break out", () => {
  assert.equal(quoted("static"), "`static`");
  assert.equal(quoted("evil`@someone\n# heading"), "`evilsomeone# heading`");
  assert.equal(quoted("x".repeat(500)).length, 202);
});

test("a ready pull request has every newest check passed and is no draft", () => {
  assert.deepEqual(readiness(candidate()), { kind: "ready" });
  assert.equal(readiness(candidate({ isDraft: true })).kind, "bounce");
});

test("a running check waits, a failed one bounces, none reported waits", () => {
  const running: Check = { name: "test", status: "IN_PROGRESS" };
  const failed: Check = {
    completedAt: "2026-12-15T10:00:00Z",
    conclusion: "FAILURE",
    name: "test",
    status: "COMPLETED",
  };
  assert.equal(readiness(candidate({ checks: [running] })).kind, "wait");
  assert.equal(readiness(candidate({ checks: [failed] })).kind, "bounce");
  assert.equal(readiness(candidate({ checks: [] })).kind, "wait");
  // A failure and a run still going on the same head: it is already known not to pass.
  assert.equal(
    readiness(candidate({ checks: [running, { ...failed, name: "static" }] }))
      .kind,
    "bounce"
  );
});

test("the queue is oldest queue comment first, then lowest number", () => {
  const order = queueOrder([
    { number: 3, queuedAt: "2026-12-15T10:05:00Z" },
    { number: 9, queuedAt: "2026-12-15T10:00:00Z" },
    { number: 2, queuedAt: "2026-12-15T10:05:00Z" },
  ]).map((each) => each.number);
  assert.deepEqual(order, [9, 2, 3]);
});

test("it merges only when CI passed on the head it proved, onto the main it proved on", () => {
  assert.deepEqual(afterProof(proof()), { kind: "merge" });
});

test("a failed, cancelled or timed-out proof bounces with the run, never loops", () => {
  const failed = afterProof(proof({ proved: "failure" }));
  assert.equal(failed.kind, "bounce");
  assert.match(
    failed.kind === "bounce" ? failed.reason : "",
    /actions\/runs\/1/u
  );
  assert.equal(afterProof(proof({ proved: "cancelled" })).kind, "bounce");
});

test("a head that moved while it was proved leaves the queue; a main that moved keeps it", () => {
  assert.equal(afterProof(proof({ headNow: "c".repeat(40) })).kind, "bounce");
  assert.equal(
    afterProof(proof({ headNow: "c".repeat(40), proved: "cancelled" })).kind,
    "bounce"
  );
  assert.equal(afterProof(proof({ mainNow: "c".repeat(40) })).kind, "keep");
});

test("a pull request that left the queue or closed while proved is left alone", () => {
  assert.equal(afterProof(proof({ queued: false })).kind, "keep");
  assert.equal(afterProof(proof({ open: false })).kind, "keep");
});

test("each prefix of a run's train is proved on a branch of its own", () => {
  assert.equal(trainBranch("123", 1), "land-queue/train-123-1");
  assert.equal(trainBranch("123", 3), "land-queue/train-123-3");
  assert.equal(prefixLabel(2), "prefix-2");
});

test("a merge refused while main moved or GitHub failed stays queued; any other refusal bounces", () => {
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
    refusalPasses("gh: Pull Request is not mergeable (HTTP 405)"),
    false
  );
});

test("a base changed to another branch during the proof bounces instead of merging there", () => {
  const moved = afterProof(proof({ baseNow: "release" }));
  assert.equal(moved.kind, "bounce");
  assert.match(moved.kind === "bounce" ? moved.reason : "", /`release`/u);
});

test("a refusal that never reached GitHub's decision stays queued", () => {
  assert.equal(
    refusalPasses(
      'Put "https://api.github.com/x": net/http: TLS handshake timeout'
    ),
    true
  );
});

test("a train takes the oldest ready pull requests in queue order, and reads no further once full", () => {
  const order = queueOrder([
    { number: 5, queuedAt: "2026-12-15T10:04:00Z" },
    { number: 1, queuedAt: "2026-12-15T10:00:00Z" },
    { number: 4, queuedAt: "2026-12-15T10:03:00Z" },
    { number: 2, queuedAt: "2026-12-15T10:01:00Z" },
    { number: 3, queuedAt: "2026-12-15T10:02:00Z" },
  ]);
  const read: number[] = [];
  // #2 waits (or bounces, or conflicts with the train so far): it is left out, and the next joins.
  const train = takeTrain(order, ({ number }, taken: readonly number[]) => {
    read.push(number);
    assert.deepEqual(
      taken,
      read.slice(0, -1).filter((each) => each !== 2)
    );
    return number === 2 ? undefined : number;
  });
  assert.equal(TRAIN_SIZE, 3);
  assert.deepEqual(train, [1, 3, 4]);
  assert.deepEqual(read, [1, 2, 3, 4]);
  assert.deepEqual(
    takeTrain([1, 2], (each: number) => each),
    [1, 2]
  );
  assert.deepEqual(
    takeTrain([1, 2], () => {}),
    []
  );
});

const job = (
  name: string,
  conclusion: string | null = "success",
  status = "completed"
): Job => ({ conclusion, name, status });

/** The jobs ci.yml runs for one prefix, all passed unless `overrides` says otherwise. */
const prefixJobs = (
  prefix: number,
  overrides: Readonly<Record<string, string | null>> = {}
): Job[] =>
  [
    "affected",
    "static",
    "test (1 of 2)",
    "test (2 of 2)",
    "pack",
    "registry",
    "templates",
    "check",
  ].map((name) => {
    const fallback = name === "registry" ? "skipped" : "success";
    return job(
      `prefix-${prefix} / ${name}`,
      overrides[name] === undefined ? fallback : overrides[name]
    );
  });

// The names GitHub gave a matrix job `name: prefix-${{ matrix.prefix }}` calling a reusable workflow
// with jobs `check` and `other`, read from the Actions API in a probe run, word for word.
const GITHUB_NAMED = [
  "prefix-1 / check",
  "prefix-1 / other",
  "prefix-2 / check",
  "prefix-2 / other",
];

test("a job of the Land run is read as its prefix and its ci.yml job", () => {
  assert.deepEqual(GITHUB_NAMED.map(parseJobName), [
    { job: "check", prefix: 1 },
    { job: "other", prefix: 1 },
    { job: "check", prefix: 2 },
    { job: "other", prefix: 2 },
  ]);
  assert.deepEqual(parseJobName("prefix-12 / test (3 of 6)"), {
    job: "test (3 of 6)",
    prefix: 12,
  });
  assert.equal(parseJobName("pick"), undefined);
  assert.equal(parseJobName("finish"), undefined);
  assert.equal(parseJobName("readme / readme"), undefined);
  assert.equal(parseJobName("prove / check"), undefined);
  assert.equal(parseJobName("prefix-0 / check"), undefined);
  assert.equal(parseJobName("prefix-1 / "), undefined);
  assert.equal(parseJobName("prefix-1x / check"), undefined);
});

/** The jobs of the ci.yml the proof runs, read as pick reads them. */
const REQUIRED = requiredJobs(
  Schema.decodeUnknownSync(CiWorkflow)(
    parse(
      readFileSync(
        new URL("../.github/workflows/ci.yml", import.meta.url),
        "utf-8"
      )
    )
  )
);

// A job name that is nothing but a matrix value, which the lander cannot tell apart from others.
const ONLY_AN_EXPRESSION = ["$", "{{ matrix.x }}"].join("");

/** The probe's reusable workflow: jobs `check` and `other`. */
const PROBE_REQUIRED = requiredJobs({ jobs: { check: {}, other: {} } });

const outcomes = (
  jobs: readonly Job[],
  count: number,
  proved: string,
  required = REQUIRED
): readonly string[] => prefixOutcomes(jobs, count, proved, required).outcomes;

test("each prefix's outcome is read from the jobs named for it", () => {
  const jobs = [
    job("pick"),
    ...prefixJobs(1),
    ...prefixJobs(2, { check: "failure", static: "failure" }),
    ...prefixJobs(3, { check: "failure", "test (2 of 2)": "cancelled" }),
  ];
  assert.deepEqual(outcomes(jobs, 3, "failure"), [
    "passed",
    "failed",
    "cancelled",
  ]);
  // The probe's own run: prefix 2's check failed, and the matrix as a whole said failure.
  assert.deepEqual(
    outcomes(
      GITHUB_NAMED.map((name) =>
        job(name, name === "prefix-2 / check" ? "failure" : "success")
      ),
      2,
      "failure",
      PROBE_REQUIRED
    ),
    ["passed", "failed"]
  );
  // A job that ran out of time is cancelled, not failed: proving it again would hold up the queue.
  assert.deepEqual(
    outcomes(
      prefixJobs(1, { check: "failure", pack: "timed_out" }),
      1,
      "failure"
    ),
    ["cancelled"]
  );
  // A job check does not need (templates) still fails its prefix.
  assert.deepEqual(
    outcomes(prefixJobs(1, { templates: "failure" }), 1, "failure"),
    ["failed"]
  );
});

test("the jobs a prefix must show passed are every job of ci.yml, read from ci.yml itself", () => {
  assert.deepEqual(REQUIRED.map((each) => each.id).toSorted(), [
    "affected",
    "check",
    "pack",
    "registry",
    "static",
    "templates",
    "test",
  ]);
  // registry runs on pull requests only, so its skip under the lander is its own condition's; check
  // runs always, so it passes only by succeeding.
  assert.equal(
    REQUIRED.find((each) => each.id === "registry")?.mayBeSkipped,
    true
  );
  assert.equal(
    REQUIRED.find((each) => each.id === "check")?.mayBeSkipped,
    false
  );
  assert.equal(
    REQUIRED.find((each) => each.id === "templates")?.mayBeSkipped,
    false
  );
  // A matrix job is found by its name, whatever the matrix puts in it.
  const shards = REQUIRED.find((each) => each.id === "test");
  assert.ok(shards !== undefined);
  assert.equal(jobPattern(shards).test("test (1 of 2)"), true);
  assert.equal(jobPattern(shards).test("templates"), false);
  // A job added to ci.yml is required the moment it is there.
  const added = requiredJobs({ jobs: { check: {}, lint: { name: "lint" } } });
  assert.deepEqual(
    added.map((each) => each.id),
    ["check", "lint"]
  );
  assert.throws(() => requiredJobs({ jobs: {} }), /no jobs/u);
  assert.throws(
    () => requiredJobs({ jobs: { odd: { name: ONLY_AN_EXPRESSION } } }),
    /expression alone/u
  );
});

test("green is a complete positive answer: a required job missing from the list leaves its prefix unknown", () => {
  // check passed and templates failed, but GitHub's list does not show templates for prefix 1.
  const jobs = [
    ...prefixJobs(1).filter((each) => !each.name.endsWith("/ templates")),
    ...prefixJobs(2),
    ...prefixJobs(3),
  ];
  const reading = prefixOutcomes(jobs, 3, "failure", REQUIRED);
  assert.deepEqual(reading.outcomes, ["unknown", "passed", "passed"]);
  assert.match(
    reading.unknown.join("\n"),
    /prefix-1: `templates` is not listed/u
  );
  // Unknown lands nothing beyond the prefixes known green, and bounces nobody.
  const verdict = trainVerdict(reading.outcomes);
  assert.equal(verdict.merge, 0);
  assert.equal(breaker(verdict, 0), undefined);
  // The prefixes known green before it still land.
  assert.deepEqual(
    outcomes(
      [
        ...prefixJobs(1),
        ...prefixJobs(2).filter((each) => !each.name.endsWith("/ templates")),
        ...prefixJobs(3, { static: "failure" }),
      ],
      3,
      "failure"
    ),
    ["passed", "unknown", "failed"]
  );
  // A required job that did not finish, or skipped with no condition of its own to skip it.
  assert.deepEqual(
    outcomes(
      [
        ...prefixJobs(1),
        ...prefixJobs(2).map((each) =>
          each.name === "prefix-2 / templates"
            ? job(each.name, null, "in_progress")
            : each
        ),
      ],
      2,
      "failure"
    ),
    ["passed", "unknown"]
  );
  assert.deepEqual(
    outcomes(
      [
        ...prefixJobs(1, { pack: "skipped" }),
        ...prefixJobs(2, { static: "failure" }),
      ],
      2,
      "failure"
    ),
    ["unknown", "failed"]
  );
  // Without ci.yml's jobs, nothing is green.
  assert.deepEqual(
    outcomes(
      [...prefixJobs(1), ...prefixJobs(2, { static: "failure" })],
      2,
      "failure",
      []
    ),
    ["unknown", "failed"]
  );
});

test("a longer train is green only where the matrix's result agrees with its jobs", () => {
  // Every prefix's jobs passed, yet the matrix failed: the list is missing something, so nothing
  // is known.
  const reading = prefixOutcomes(
    [...prefixJobs(1), ...prefixJobs(2)],
    2,
    "failure",
    REQUIRED
  );
  assert.deepEqual(reading.outcomes, ["unknown", "unknown"]);
  assert.match(reading.unknown.join(""), /matrix's result is `failure`/u);
  // The matrix succeeded, yet a prefix's jobs say it failed.
  assert.deepEqual(
    outcomes(
      [...prefixJobs(1), ...prefixJobs(2, { static: "failure" })],
      2,
      "success"
    ),
    ["unknown", "unknown"]
  );
  assert.deepEqual(
    outcomes([...prefixJobs(1), ...prefixJobs(2)], 2, "success"),
    ["passed", "passed"]
  );
  // No job named as a prefix's at all, whatever the matrix says.
  assert.deepEqual(
    outcomes([job("pick"), job("prove / check")], 2, "success"),
    ["unknown", "unknown"]
  );
  assert.deepEqual(outcomes([], 2, "failure"), ["unknown", "unknown"]);
});

test("a train of one is read from the matrix's result, its own complete result", () => {
  const noCheck = prefixJobs(1).filter(
    (each) => !each.name.endsWith("/ check")
  );
  assert.deepEqual(outcomes(noCheck, 1, "failure"), ["failed"]);
  assert.deepEqual(outcomes([], 1, "success"), ["passed"]);
  assert.deepEqual(outcomes([], 1, "failure"), ["failed"]);
  assert.deepEqual(outcomes([], 1, "cancelled"), ["cancelled"]);
  assert.deepEqual(
    outcomes([job("prefix-1 / check", null, "in_progress")], 1, "failure"),
    ["failed"]
  );
  // Its jobs all passed but the matrix failed: a job the list did not show failed.
  assert.deepEqual(outcomes(prefixJobs(1), 1, "failure"), ["failed"]);
  // A result that says nothing settles nothing.
  assert.deepEqual(outcomes([], 1, "skipped"), ["unknown"]);
  // A failure GitHub listed is not passed over because the whole said otherwise.
  assert.deepEqual(
    outcomes(prefixJobs(1, { check: "failure" }), 1, "success"),
    ["failed"]
  );
  // With no job name readable at all, it still lands or bounces on the matrix's result.
  assert.deepEqual(
    outcomes([job("prove / check")], TRAIN_WHEN_UNREADABLE, "success"),
    ["passed"]
  );
});

test("a train with an unknown prefix makes the next run's train one, whatever starts that run", () => {
  assert.equal(wantsSmallTrain(["passed", "unknown"]), true);
  assert.equal(wantsSmallTrain(["passed", "failed"]), false);
  // The next run reads the last finish that settled, not the dispatch that started it.
  assert.equal(previousTrain(["", SMALL_TRAIN]), "small");
  assert.equal(
    previousTrain(["Process completed with exit code 1."]),
    "default"
  );
  assert.equal(nextTrainSize(undefined, "small"), TRAIN_WHEN_UNREADABLE);
  assert.equal(nextTrainSize("3", "small"), TRAIN_WHEN_UNREADABLE);
  // Not knowing what the last one said is a train of one too: smaller is only slower.
  assert.equal(nextTrainSize(undefined, "unread"), TRAIN_WHEN_UNREADABLE);
  assert.equal(nextTrainSize(undefined, "default"), TRAIN_SIZE);
  assert.equal(nextTrainSize("2", "default"), 2);
  // A run whose finish was skipped (nothing ready) or cancelled says nothing; an earlier one is read.
  assert.equal(finishSettled("success"), true);
  assert.equal(finishSettled("failure"), true);
  assert.equal(finishSettled("skipped"), false);
  assert.equal(finishSettled("cancelled"), false);
  assert.equal(finishSettled(null), false);
  assert.equal(finishSettled(undefined), false);
  // A workflow command's title holds neither of the characters that end it.
  assert.doesNotMatch(SMALL_TRAIN, /[:,]/u);
});

test("a run takes the train its dispatch asked for, else the default", () => {
  assert.equal(trainSize("1"), 1);
  assert.equal(trainSize("2"), 2);
  assert.equal(trainSize(String(TRAIN_SIZE)), TRAIN_SIZE);
  // The schedule and workflow_run start it with no input at all.
  assert.equal(trainSize(undefined), TRAIN_SIZE);
  assert.equal(trainSize(""), TRAIN_SIZE);
  for (const asked of ["0", "-1", "4", "1.5", "one", " 1x"]) {
    assert.equal(trainSize(asked), TRAIN_SIZE, asked);
  }
});

test("the train merges its longest prefix that passed with every shorter one", () => {
  assert.deepEqual(trainVerdict(["passed", "passed", "passed"]), { merge: 3 });
  assert.deepEqual(trainVerdict(["failed", "passed", "passed"]), {
    merge: 0,
    next: { index: 0, outcome: "failed" },
  });
  // A later prefix passing says nothing once a shorter one failed: it holds the one that failed.
  assert.deepEqual(trainVerdict(["passed", "failed", "passed"]), {
    merge: 1,
    next: { index: 1, outcome: "failed" },
  });
  assert.deepEqual(trainVerdict(["passed", "cancelled", "failed"]), {
    merge: 1,
    next: { index: 1, outcome: "cancelled" },
  });
  assert.deepEqual(trainVerdict(["passed", "passed", "unknown"]), {
    merge: 2,
    next: { index: 2, outcome: "unknown" },
  });
  assert.deepEqual(trainVerdict([]), { merge: 0 });
});

test("the pull request that broke its prefix bounces once every one ahead of it landed", () => {
  // Prefix 1 failed: the first pull request broke it, with nobody ahead of it.
  assert.equal(breaker(trainVerdict(["failed", "passed"]), 0), 0);
  // A middle failure: the second broke it, the third stays queued, untouched.
  assert.equal(breaker(trainVerdict(["passed", "failed", "failed"]), 1), 1);
  assert.equal(breaker(trainVerdict(["passed", "cancelled"]), 1), 1);
  // One ahead of it did not land: what failed is a stack that will not be main.
  assert.equal(breaker(trainVerdict(["passed", "failed"]), 0), undefined);
  // All green, or a result GitHub did not give: nobody bounces.
  assert.equal(breaker(trainVerdict(["passed", "passed"]), 2), undefined);
  assert.equal(breaker(trainVerdict(["passed", "unknown"]), 1), undefined);
});

test("a bounce names the prefix it failed in and the pull requests ahead of it", () => {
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

test("a later pull request of the train merges only onto the commit the one before it merged as", () => {
  const merged = "d".repeat(40);
  assert.deepEqual(afterProof(proof({ base: merged, mainNow: merged })), {
    kind: "merge",
  });
  assert.equal(afterProof(proof({ base: merged, mainNow: BASE })).kind, "keep");
});

test("one pull request whose prefix GitHub declines to take leaves alone; one that never reached GitHub waits", () => {
  const declined = pushAnswer(
    [
      "remote: error: GH013: Repository rule violations found for refs/heads/land-queue/train-1-2.",
      "remote: - GITHUB PUSH PROTECTION",
      "To https://github.com/owner/repo",
      " ! [remote rejected] 0123abc -> land-queue/train-1-2 (push declined due to repository rule violations)",
      "error: failed to push some refs to 'https://github.com/owner/repo'",
    ].join("\n")
  );
  assert.equal(declined.kind, "refused");
  assert.match(
    declined.reason,
    /push declined due to repository rule violations/u
  );
  assert.match(declined.reason, /GH013/u);
  assert.equal(
    pushAnswer(
      " ! [remote rejected] 0123abc -> land-queue/train-1-1 (pre-receive hook declined)"
    ).kind,
    "refused"
  );
  // Nothing GitHub decided: the pull request is passed over this time and the train goes on.
  assert.equal(
    pushAnswer(
      "fatal: unable to access 'https://github.com/owner/repo/': Could not resolve host: github.com"
    ).kind,
    "unreached"
  );
  assert.equal(
    pushAnswer("Command failed: git push\nspawnSync git ETIMEDOUT").kind,
    "unreached"
  );
});

test("a head pushed and queued again since pick read the queue stays queued", () => {
  const moved = "c".repeat(40);
  // What pick read at its start: the approval of the old head. The pull request is now at another.
  const first = candidate({ head: moved });
  let reread = 0;
  const { candidate: now, ready } = readinessRechecked(first, () => {
    reread += 1;
    return candidate({
      head: moved,
      queued: { by: "writer", head: moved, kind: "by-writer" },
    });
  });
  assert.deepEqual(ready, { kind: "ready" });
  assert.equal(now.head, moved);
  assert.equal(reread, 1);
  // Read again and still moved with no new approval: it leaves the queue.
  assert.equal(readinessRechecked(first, () => first).ready.kind, "bounce");
  // A ready one is not read twice.
  readinessRechecked(candidate(), () => {
    throw new Error("read again");
  });
});

test("a bounce says why before the label comes off, and keeps the label when it could not say", () => {
  const steps: string[] = [];
  assert.equal(
    bounceInOrder(
      () => {
        steps.push("say");
        return false;
      },
      () => {
        steps.push("unqueue");
        return true;
      }
    ),
    "unsaid"
  );
  assert.deepEqual(steps, ["say"]);
  assert.equal(
    bounceInOrder(
      () => {
        steps.push("say");
        return true;
      },
      () => {
        steps.push("unqueue");
        return true;
      }
    ),
    "out"
  );
  assert.deepEqual(steps, ["say", "say", "unqueue"]);
  assert.equal(
    bounceInOrder(
      () => true,
      () => false
    ),
    "said"
  );
});

const seen = (overrides: Partial<SeenComment> = {}): SeenComment => ({
  at: "2026-12-15T10:00:00Z",
  body: queueComment(HEAD),
  by: "writer",
  updatedAt: "2026-12-15T10:00:00Z",
  ...overrides,
});

const NOW = Date.parse("2026-12-15T12:00:00Z");

const writer = (): string => "write";

test("an edited queue comment does not count, and who may write is asked of whoever answers now", () => {
  const entry = (
    comments: readonly SeenComment[],
    permission: (login: string) => string | undefined = writer
  ) =>
    queueEntry({ comments, labeled: "", now: NOW, unlabeled: "" }, permission)
      .queued;
  assert.deepEqual(entry([seen()]), {
    by: "writer",
    head: HEAD,
    kind: "by-writer",
  });
  // Changed after it was written: what it approves is not what was written.
  assert.deepEqual(entry([seen({ updatedAt: "2026-12-15T10:05:00Z" })]), {
    kind: "none",
    recent: false,
  });
  // An earlier comment written once still counts behind an edited one.
  const older = seen({
    at: "2026-12-15T09:00:00Z",
    updatedAt: "2026-12-15T09:00:00Z",
  });
  assert.equal(
    entry([
      older,
      seen({
        body: queueComment("c".repeat(40)),
        updatedAt: "2026-12-15T11:00:00Z",
      }),
    ]).kind,
    "by-writer"
  );
  // Write access taken away by the time it is asked: the comment no longer queues it.
  assert.equal(entry([seen()], () => "read").kind, "none");
  assert.equal(entry([seen()], () => {}).kind, "unknown");
  // A comment from before the label last came off is stale; a label new enough still waits.
  assert.equal(
    queueEntry(
      {
        comments: [seen()],
        labeled: "",
        now: NOW,
        unlabeled: "2026-12-15T11:00:00Z",
      },
      writer
    ).queued.kind,
    "stale"
  );
  assert.deepEqual(
    queueEntry(
      {
        comments: [],
        labeled: new Date(NOW - COMMENT_GRACE_MS / 2).toISOString(),
        now: NOW,
        unlabeled: "",
      },
      writer
    ).queued,
    { kind: "none", recent: true }
  );
});

test("a merge GitHub did not answer about still says landed, so the README job runs", () => {
  assert.equal(saysLanded("no-answer"), true);
  assert.equal(saysLanded("merged"), true);
  assert.equal(saysLanded("refused"), false);
});

test("a conflict with a pull request ahead in the train waits; only a conflict with main bounces", () => {
  assert.equal(afterConflict(0, "conflict"), "bounce");
  assert.equal(afterConflict(2, "conflict"), "bounce");
  assert.equal(afterConflict(1, "clean"), "wait");
});

test("a log line never names #undefined", () => {
  assert.equal(pullRef(7), "#7");
  assert.equal(pullRef(undefined).includes("undefined"), false);
});
