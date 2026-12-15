import assert from "node:assert/strict";

import { test } from "vitest";

import type { Check } from "./land-decision.ts";
import type { Candidate, Proof } from "./lander-decision.ts";
import {
  afterProof,
  canWrite,
  queueBranch,
  queueComment,
  queuedHead,
  queueOrder,
  quoted,
  readiness,
  refusalPasses,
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
  base: BASE,
  baseNow: "main",
  head: HEAD,
  headNow: HEAD,
  mainNow: BASE,
  open: true,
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

test("each pull request is proved on a branch of its own", () => {
  assert.equal(queueBranch(42), "land-queue/42");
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
