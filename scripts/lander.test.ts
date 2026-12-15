import assert from "node:assert/strict";

import { test } from "vitest";

import type { Check } from "./land-decision.ts";
import type { Candidate, Job, Proof } from "./lander-decision.ts";
import {
  afterProof,
  breaker,
  canWrite,
  parseJobName,
  prefixLabel,
  prefixOutcomes,
  queueComment,
  queuedHead,
  queueOrder,
  quoted,
  readiness,
  refusalPasses,
  TRAIN_SIZE,
  TRAIN_WHEN_UNREADABLE,
  takeTrain,
  trainBranch,
  trainSize,
  trainVerdict,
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

const read = (...outcomes: string[]) => ({ kind: "read", outcomes });

test("each prefix's outcome is read from the jobs named for it", () => {
  const jobs = [
    job("pick"),
    ...prefixJobs(1),
    ...prefixJobs(2, { check: "failure", static: "failure" }),
    ...prefixJobs(3, { check: "failure", "test (2 of 2)": "cancelled" }),
  ];
  assert.deepEqual(
    prefixOutcomes(jobs, 3, "failure"),
    read("passed", "failed", "cancelled")
  );
  // The probe's own run: prefix 2's check failed, and the matrix as a whole said failure.
  assert.deepEqual(
    prefixOutcomes(
      GITHUB_NAMED.map((name) =>
        job(name, name === "prefix-2 / check" ? "failure" : "success")
      ),
      2,
      "failure"
    ),
    read("passed", "failed")
  );
  // A job that ran out of time is cancelled, not failed: proving it again would hold up the queue.
  assert.deepEqual(
    prefixOutcomes(
      prefixJobs(1, { check: "failure", pack: "timed_out" }),
      1,
      "failure"
    ),
    read("cancelled")
  );
  // A job check does not need (templates) still fails its prefix.
  assert.deepEqual(
    prefixOutcomes(prefixJobs(1, { templates: "failure" }), 1, "failure"),
    read("failed")
  );
});

test("a train of one the list does not settle is read from the matrix's result, its own", () => {
  const noCheck = prefixJobs(1).filter(
    (each) => !each.name.endsWith("/ check")
  );
  assert.deepEqual(prefixOutcomes(noCheck, 1, "failure"), read("failed"));
  assert.deepEqual(prefixOutcomes([], 1, "success"), read("passed"));
  assert.deepEqual(prefixOutcomes([], 1, "failure"), read("failed"));
  assert.deepEqual(prefixOutcomes([], 1, "cancelled"), read("cancelled"));
  assert.deepEqual(
    prefixOutcomes(
      [job("prefix-1 / check", null, "in_progress")],
      1,
      "failure"
    ),
    read("failed")
  );
  // A result that says nothing settles nothing.
  assert.deepEqual(prefixOutcomes([], 1, "skipped"), read("missing"));
  // A failure GitHub listed is not passed over because the whole said otherwise.
  assert.deepEqual(
    prefixOutcomes(prefixJobs(1, { check: "failure" }), 1, "success"),
    read("failed")
  );
});

/** Asserts that a train of two reads as unreadable, for the reason given. */
const unreadable = (
  jobs: readonly Job[],
  proved: string,
  reason: RegExp
): void => {
  const reading = prefixOutcomes(jobs, 2, proved);
  assert.equal(reading.kind, "unreadable");
  assert.match(reading.kind === "unreadable" ? reading.reason : "", reason);
};

test("a longer train whose prefixes cannot be read lands and bounces nothing", () => {
  // No job parses as a prefix's, as when GitHub's names change: the matrix's success is not trusted
  // for a train it cannot tell apart, nor its failure blamed on any one pull request.
  unreadable([job("pick"), job("prove / check")], "success", /no job/u);
  unreadable([job("pick"), job("prove / check")], "failure", /no job/u);
  unreadable([], "success", /no job/u);
  // A prefix with no check job, even with every job of the other passed.
  unreadable(
    [
      ...prefixJobs(1),
      ...prefixJobs(2).filter((each) => !each.name.endsWith("/ check")),
    ],
    "success",
    /no `check` job is named for prefix-2$/u
  );
  // A failure listed for prefix 1 does not make prefix 2's missing check readable.
  unreadable(
    [...prefixJobs(1, { static: "failure" }), job("prefix-2 / other")],
    "failure",
    /prefix-2/u
  );
  // A check that has not finished.
  unreadable(
    [...prefixJobs(1), job("prefix-2 / check", null, "in_progress")],
    "failure",
    /the jobs of prefix-2 did not finish/u
  );
});

test("the run after an unreadable one takes a train that its matrix's result alone settles", () => {
  assert.equal(trainSize(String(TRAIN_WHEN_UNREADABLE)), 1);
  // With no job name readable at all, that train still lands or bounces on the matrix's result.
  assert.deepEqual(
    prefixOutcomes([job("prove / check")], TRAIN_WHEN_UNREADABLE, "success"),
    read("passed")
  );
  assert.deepEqual(
    prefixOutcomes([job("prove / check")], TRAIN_WHEN_UNREADABLE, "failure"),
    read("failed")
  );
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
  assert.deepEqual(trainVerdict(["passed", "passed", "missing"]), {
    merge: 2,
    next: { index: 2, outcome: "missing" },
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
  assert.equal(breaker(trainVerdict(["passed", "missing"]), 1), undefined);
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
