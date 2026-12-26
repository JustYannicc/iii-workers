import assert from "node:assert/strict";

import { test } from "vitest";

import type { Check } from "./land-decision.ts";
import { takeTrain } from "./lander-decision.ts";
import type {
  Candidate,
  Listed,
  NotedVerdict,
  Queued,
  SeenComment,
  SeenRun,
} from "./lander-queue.ts";
import {
  ACTIONS_LOGIN,
  canWrite,
  isLandRun,
  MOST_READ,
  parseVerdictNote,
  QUEUE_WINDOW_DAYS,
  queueComment,
  queuedHead,
  queueEntry,
  queueOrder,
  quoted,
  readiness,
  toRead,
  verdictComment,
  verdictHead,
  verdictNote,
  verdictRecord,
  verdictStep,
  windowStart,
} from "./lander-queue.ts";

const HEAD = "a".repeat(40);
const OTHER = "c".repeat(40);

const passed = (name: string): Check => ({
  completedAt: "2026-12-15T10:00:00Z",
  conclusion: "SUCCESS",
  name,
  status: "COMPLETED",
});

const approved: Queued = {
  at: "2026-12-15T10:00:00Z",
  by: "writer",
  head: HEAD,
  kind: "approved",
};

const candidate = (overrides: Partial<Candidate> = {}): Candidate => ({
  base: "main",
  checks: [passed("static"), passed("all-green"), passed("CI / by-hand")],
  head: HEAD,
  isDraft: false,
  queued: approved,
  ...overrides,
});

const ROLES = new Map([
  [ACTIONS_LOGIN, "none"],
  ["outsider", "read"],
  ["writer", "write"],
]);
const roles = (login: string): string | undefined => ROLES.get(login);

/** Comments in the order they were written: ids and times grow with each. */
const thread = (
  ...comments: readonly { readonly body: string; readonly by: string }[]
): SeenComment[] =>
  comments.map((each, index) => {
    const at = `2026-12-15T10:${String(index).padStart(2, "0")}:00Z`;
    return { ...each, at, id: 100 + index, updatedAt: at };
  });

const approve = (head = HEAD, by = "writer") => ({
  body: queueComment(head),
  by,
});
const judged = (head = HEAD, by = ACTIONS_LOGIN) => ({
  body: verdictComment(head, "checks that did not pass on its head"),
  by,
});

test("only someone who can write to the repository queues a pull request", () => {
  assert.equal(canWrite("admin"), true);
  assert.equal(canWrite("maintain"), true);
  assert.equal(canWrite("write"), true);
  assert.equal(canWrite("triage"), false);
  assert.equal(canWrite("read"), false);
  assert.deepEqual(queueEntry(thread(approve(HEAD, "outsider")), [], roles), {
    kind: "none",
  });
});

test("an approval and a verdict each name one exact head, and nothing else reads as one", () => {
  assert.equal(queuedHead(queueComment(HEAD)), HEAD);
  assert.equal(queuedHead(`${queueComment(HEAD)} please`), undefined);
  assert.equal(queuedHead("Queued to land at abc."), undefined);
  assert.equal(verdictHead(verdictComment(HEAD, "a reason")), HEAD);
  assert.equal(verdictHead("Not landed: a reason."), undefined);
  assert.deepEqual(parseVerdictNote(verdictNote(12, HEAD, "a reason")), {
    head: HEAD,
    number: 12,
  });
  assert.equal(parseVerdictNote("#12 at abc: a reason"), undefined);
});

test("a writer's approval of a head queues it until a verdict on that head follows", () => {
  assert.deepEqual(queueEntry(thread(approve()), [], roles), {
    at: "2026-12-15T10:00:00Z",
    by: "writer",
    head: HEAD,
    kind: "approved",
  });
  assert.deepEqual(queueEntry(thread(approve(), judged()), [], roles), {
    kind: "none",
  });
  // A verdict on another head says nothing about this one.
  assert.equal(
    queueEntry(thread(approve(), judged(OTHER)), [], roles).kind,
    "approved"
  );
});

// Reproduction: on the label-and-comment queue, a verdict posted, then the lander's pending label
// deletion ran after a writer queued the same head again, and the new approval read as stale with
// nothing to say why. There the history below gave `stale`; here nothing deletes anything, and the
// approval after the verdict queues it.
test("an approval written after a verdict queues the pull request again, whatever else ran", () => {
  const history = thread(approve(), judged(), approve());
  assert.equal(queueEntry(history, [], roles).kind, "approved");
  // Only an approval after the verdict counts: ids order them, even within one second.
  const sameSecond = history.map((each) => ({
    ...each,
    at: "2026-12-15T10:00:00Z",
    updatedAt: "2026-12-15T10:00:00Z",
  }));
  assert.equal(queueEntry(sameSecond, [], roles).kind, "approved");
  assert.equal(queueEntry(sameSecond.slice(0, 2), [], roles).kind, "none");
});

// Reproduction: a verdict that could not be posted kept the label and the approval, so the same
// pull request was picked first again on every run and nothing behind it landed. Here the verdict
// goes to an annotation, which pick reads as a verdict, so the next train takes the one behind it.
test("a verdict that could not be posted still takes the pull request out, so the queue moves on", () => {
  assert.equal(verdictRecord(false), "annotation");
  assert.equal(verdictRecord(true), "comment");
  const noted: NotedVerdict[] = [{ at: "2026-12-15T11:00:00Z", head: HEAD }];
  const first = thread(approve());
  assert.equal(queueEntry(first, noted, roles).kind, "none");
  const entries = new Map<number, Queued>([
    [1, queueEntry(first, noted, roles)],
    [2, queueEntry(thread(approve(OTHER)), [], roles)],
  ]);
  const train = takeTrain(
    queueOrder([
      { number: 1, queuedAt: "2026-12-15T10:00:00Z" },
      { number: 2, queuedAt: "2026-12-15T10:01:00Z" },
    ]),
    ({ number }) =>
      readiness(
        candidate({
          head: number === 1 ? HEAD : OTHER,
          queued: entries.get(number) ?? {
            kind: "unknown",
            reason: "GitHub did not say who may write to the repository",
          },
        })
      ).kind === "ready"
        ? number
        : undefined
  );
  assert.deepEqual(train, [2]);
  // An approval written after the job that left the annotation ended queues it again.
  assert.equal(
    queueEntry(
      [
        {
          ...approve(),
          at: "2026-12-15T11:05:00Z",
          id: 300,
          updatedAt: "2026-12-15T11:05:00Z",
        },
      ],
      noted,
      roles
    ).kind,
    "approved"
  );
  // One written while that job ran counts as older: the safe side.
  assert.equal(
    queueEntry(
      [
        {
          ...approve(),
          at: "2026-12-15T11:00:00Z",
          id: 300,
          updatedAt: "2026-12-15T11:00:00Z",
        },
      ],
      noted,
      roles
    ).kind,
    "none"
  );
});

test("a verdict counts from the lander or a writer, never from anyone else", () => {
  assert.equal(
    queueEntry(thread(approve(), judged(HEAD, "outsider")), [], roles).kind,
    "approved"
  );
  assert.equal(
    queueEntry(thread(approve(), judged(HEAD, "writer")), [], roles).kind,
    "none"
  );
});

test("an edited approval does not count; the newest unedited one by a writer does", () => {
  const [first, second] = thread(approve(OTHER), approve());
  assert.ok(first !== undefined && second !== undefined);
  const edited = { ...second, updatedAt: "2026-12-15T12:00:00Z" };
  const entry = queueEntry([first, edited], [], roles);
  assert.equal(entry.kind === "approved" ? entry.head : "", OTHER);
});

test("when GitHub does not say who may write, it is not known, and it waits", () => {
  const entry = queueEntry(thread(approve(HEAD, "stranger")), [], roles);
  assert.deepEqual(entry, {
    kind: "unknown",
    reason: "GitHub did not say who may write to the repository",
  });
  assert.equal(readiness(candidate({ queued: entry })).kind, "wait");
  // A verdict from the lander decides it whatever else is unknown.
  assert.equal(
    queueEntry(thread(approve(), judged(HEAD, "stranger"), judged()), [], roles)
      .kind,
    "none"
  );
});

test("a listed pull request with no current approval is passed over without a word", () => {
  assert.deepEqual(readiness(candidate({ queued: { kind: "none" } })), {
    kind: "skip",
  });
  // A push after the approval: the approval is of a head it no longer has.
  assert.deepEqual(readiness(candidate({ head: OTHER })), { kind: "skip" });
});

test("a ready pull request has every newest check passed, merges into main and is no draft", () => {
  assert.deepEqual(readiness(candidate()), { kind: "ready" });
  assert.equal(readiness(candidate({ isDraft: true })).kind, "bounce");
  const based = readiness(candidate({ base: "release" }));
  assert.equal(based.kind, "bounce");
  assert.match(based.kind === "bounce" ? based.reason : "", /`release`/u);
});

test("a failed by-hand check gets its verdict once the others have ended", () => {
  const answer = readiness(
    candidate({
      checks: [
        { name: "static", status: "IN_PROGRESS" },
        { ...passed("by-hand"), conclusion: "FAILURE" },
      ],
    })
  );
  assert.equal(answer.kind, "wait");
});

test("a check that failed beside the by-hand one is what the verdict names", () => {
  const answer = readiness(
    candidate({
      checks: [
        { ...passed("static"), conclusion: "FAILURE" },
        { ...passed("by-hand"), conclusion: "FAILURE" },
      ],
    })
  );
  assert.equal(answer.kind, "bounce");
  assert.match(
    answer.kind === "bounce" ? answer.reason : "",
    /^checks that did not pass on its head/u
  );
});

test("a running check waits, a failed one gets a verdict, a failed by-hand check bounces, and a missing one is left to the train's own run", () => {
  const running: Check = { name: "static", status: "IN_PROGRESS" };
  const failed: Check = { ...passed("static"), conclusion: "FAILURE" };
  assert.equal(
    readiness(candidate({ checks: [running, passed("by-hand")] })).kind,
    "wait"
  );
  assert.equal(
    readiness(candidate({ checks: [failed, passed("by-hand")] })).kind,
    "bounce"
  );
  // A head older than the by-hand job: ready, since the prefix's own by-hand decides.
  const missing = readiness(
    candidate({ checks: [passed("static"), passed("all-green")] })
  );
  assert.equal(missing.kind, "ready");
  const red = readiness(
    candidate({
      checks: [
        passed("static"),
        passed("all-green"),
        { ...passed("by-hand"), conclusion: "FAILURE" },
      ],
    })
  );
  assert.equal(red.kind, "bounce");
  assert.match(
    red.kind === "bounce" ? red.reason : "",
    /independent read and merge it by hand/u
  );
});

test("the queue is oldest approval first, then lowest number", () => {
  const order = queueOrder([
    { number: 3, queuedAt: "2026-12-15T10:05:00Z" },
    { number: 9, queuedAt: "2026-12-15T10:00:00Z" },
    { number: 2, queuedAt: "2026-12-15T10:05:00Z" },
  ]).map((each) => each.number);
  assert.deepEqual(order, [9, 2, 3]);
});

test("names from GitHub go into comments quoted, unable to mention anyone or break out", () => {
  assert.equal(quoted("a`b@c\nd"), "`abcd`");
  assert.equal(quoted("x".repeat(300)).length, 202);
});

test("every verdict is posted only on the pull request read again, still queued at that head", () => {
  const fixed = { byReadiness: false, head: HEAD, reason: "it conflicts" };
  const now = { candidate: candidate(), open: true };
  assert.deepEqual(verdictStep(fixed, now), {
    kind: "post",
    reason: "it conflicts",
  });
  // Queued again at a new head since it was read: the verdict on the old one is not said.
  assert.deepEqual(
    verdictStep(fixed, {
      candidate: candidate({
        head: OTHER,
        queued: { ...approved, head: OTHER },
      }),
      open: true,
    }),
    { kind: "drop" }
  );
  // A verdict, or a push, already took it out; it closed.
  assert.deepEqual(
    verdictStep(fixed, {
      candidate: candidate({ queued: { kind: "none" } }),
      open: true,
    }),
    { kind: "drop" }
  );
  assert.deepEqual(verdictStep(fixed, { ...now, open: false }), {
    kind: "drop",
  });
  // One readiness found is said only if readiness, read again, still finds one, as it says now.
  const draft = { byReadiness: true, head: HEAD, reason: "it is a draft" };
  assert.deepEqual(verdictStep(draft, now), { kind: "drop" });
  const bounced = verdictStep(draft, {
    candidate: candidate({ base: "release" }),
    open: true,
  });
  assert.equal(bounced.kind, "post");
  assert.match(bounced.kind === "post" ? bounced.reason : "", /`release`/u);
});

// Reproduction: finish re-read a pull request's checks before a verdict without the permission to
// read them, the re-read failed, and the verdict returned before anything was said: the pull
// request whose prefix failed stayed queued and was proved, and failed, on every run. A failed
// re-read, or one that did not say who may write, now notes the verdict as an annotation, which
// the next pick reads as one on that head.
test("a verdict whose re-read failed falls through to an annotation, never to nothing", () => {
  const failed = {
    byReadiness: false,
    head: HEAD,
    reason: "CI failed on it",
  };
  assert.deepEqual(verdictStep(failed, undefined), {
    kind: "note",
    reason: "CI failed on it",
  });
  assert.deepEqual(
    verdictStep(failed, {
      candidate: candidate({
        queued: {
          kind: "unknown",
          reason: "GitHub did not say who may write to the repository",
        },
      }),
      open: true,
    }),
    { kind: "note", reason: "CI failed on it" }
  );
  // The annotation takes out that head's approval, so the next train goes on without it.
  assert.equal(
    queueEntry(
      thread(approve()),
      [{ at: "2026-12-15T11:00:00Z", head: HEAD }],
      roles
    ).kind,
    "none"
  );
});

const listed = (number: number, updatedAt: string, state = "open"): Listed => ({
  number,
  state,
  updatedAt,
});

// The label is never taken off, so the listed set only grows; a pick reads only what can still be
// queued, and a bounded number of those.
test("a pick reads open pull requests active in the window, least recently active first, at most a few", () => {
  const oldest = windowStart(Date.parse("2026-12-15T12:00:00Z"));
  assert.equal(oldest, "2026-12-12T12:00:00Z");
  assert.equal(QUEUE_WINDOW_DAYS, 3);
  const { read, unread } = toRead(
    [
      listed(1, "2026-12-15T10:00:00Z"),
      listed(2, "2026-12-13T10:00:00Z"),
      // Closed or merged: never read, however recent.
      listed(3, "2026-12-15T11:00:00Z", "closed"),
      // No activity in the window: any approval on it has lapsed.
      listed(4, "2026-12-01T10:00:00Z"),
      listed(5, "2026-12-14T10:00:00Z"),
    ],
    oldest
  );
  assert.deepEqual(read, [2, 5, 1]);
  assert.equal(unread, 0);
  const many = Array.from({ length: MOST_READ + 4 }, (_, index) =>
    listed(index + 1, `2026-12-14T10:${String(index).padStart(2, "0")}:00Z`)
  );
  const capped = toRead(many, oldest);
  assert.equal(capped.read.length, MOST_READ);
  assert.equal(capped.read[0], 1);
  assert.equal(capped.unread, 4);
});

// An approval outlives no verdict that could end it: annotations are read back only as far as the
// window, so an approval older than that has lapsed, and `pnpm land` queues it again.
test("an approval written before the window has lapsed", () => {
  const history = thread(approve());
  assert.equal(
    queueEntry(history, [], roles, "2026-12-15T09:59:59Z").kind,
    "approved"
  );
  assert.equal(
    queueEntry(history, [], roles, "2026-12-15T10:00:01Z").kind,
    "none"
  );
  // A fresh approval after a lapsed one queues it again.
  assert.equal(
    queueEntry(thread(approve(), approve()), [], roles, "2026-12-15T10:00:30Z")
      .kind,
    "approved"
  );
});

const landRun = (overrides: Partial<SeenRun> = {}): SeenRun => ({
  event: "schedule",
  headBranch: "main",
  headRepository: "owner/repo",
  path: ".github/workflows/land.yml",
  repository: "owner/repo",
  ...overrides,
});

test("verdicts and train sizes are read only from the lander's own runs on main", () => {
  assert.equal(isLandRun(landRun(), "owner/repo"), true);
  assert.equal(
    isLandRun(landRun({ event: "workflow_dispatch" }), "owner/repo"),
    true
  );
  assert.equal(
    isLandRun(landRun({ headBranch: "topic" }), "owner/repo"),
    false
  );
  assert.equal(
    isLandRun(landRun({ path: ".github/workflows/ci.yml" }), "owner/repo"),
    false
  );
  assert.equal(
    isLandRun(landRun({ event: "pull_request" }), "owner/repo"),
    false
  );
  assert.equal(
    isLandRun(landRun({ headRepository: "fork/repo" }), "owner/repo"),
    false
  );
});
