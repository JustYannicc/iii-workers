import assert from "node:assert/strict";

import { test } from "vitest";

import type { Check } from "./land-decision.ts";
import type { Candidate, Proof } from "./lander-decision.ts";
import {
  afterProof,
  canWrite,
  queueBranch,
  queueOrder,
  readiness,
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
  isDraft: false,
  labeledBy: "writer",
  labelerCanWrite: true,
  ...overrides,
});

const proof = (overrides: Partial<Proof> = {}): Proof => ({
  base: BASE,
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
  const ready = readiness(
    candidate({ labeledBy: "stranger", labelerCanWrite: false })
  );
  assert.equal(ready.kind, "bounce");
  assert.match(ready.kind === "bounce" ? ready.reason : "", /stranger/u);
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

test("the queue is oldest label first, then lowest number", () => {
  const order = queueOrder([
    { labeledAt: "2026-12-15T10:05:00Z", number: 3 },
    { labeledAt: "2026-12-15T10:00:00Z", number: 9 },
    { labeledAt: "2026-12-15T10:05:00Z", number: 2 },
  ]).map((each) => each.number);
  assert.deepEqual(order, [9, 2, 3]);
});

test("it merges only when CI passed on the head it proved, onto the main it proved on", () => {
  assert.deepEqual(afterProof(proof()), { kind: "merge" });
});

test("a failed proof bounces with the run, a cancelled one stays queued", () => {
  const failed = afterProof(proof({ proved: "failure" }));
  assert.equal(failed.kind, "bounce");
  assert.match(
    failed.kind === "bounce" ? failed.reason : "",
    /actions\/runs\/1/u
  );
  assert.equal(afterProof(proof({ proved: "cancelled" })).kind, "keep");
});

test("a head or main that moved while it was proved keeps it queued, unmerged", () => {
  assert.equal(afterProof(proof({ headNow: "c".repeat(40) })).kind, "keep");
  assert.equal(afterProof(proof({ mainNow: "c".repeat(40) })).kind, "keep");
});

test("a pull request that left the queue or closed while proved is left alone", () => {
  assert.equal(afterProof(proof({ queued: false })).kind, "keep");
  assert.equal(afterProof(proof({ open: false })).kind, "keep");
});

test("each pull request is proved on a branch of its own", () => {
  assert.equal(queueBranch(42), "land-queue/42");
});
