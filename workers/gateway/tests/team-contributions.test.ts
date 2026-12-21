import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Schema } from "effect";
import { quarter, Seal, Turn } from "ledger/contracts";
import { test } from "vitest";

import { Contributions } from "../src/team/contributions.ts";

const directory = { directoryRevision: 0, directoryHistory: "a".repeat(64) };
const callers = ["first-owner", "second-owner", "third-owner"];
const cell = { team: "alpha", provider: "lab", model: "one" };
const turn = Schema.decodeUnknownSync(Turn)({
  ...cell,
  bucket: 0,
  status: "ok",
  final: true,
  input: 1,
  output: 0,
  cacheRead: null,
  cacheWrite: null,
  actualUsd: null,
  latencyMs: null,
  waitMs: 0,
  generationMs: null,
  peakStreams: 1,
});
const readSeal = Schema.decodeUnknownSync(Seal, { onExcessProperty: "error" });
const record = (
  counts: Contributions,
  outcome: typeof turn,
  caller: string,
  evidence: Parameters<Contributions["admit"]>[2]
) => {
  const deliveryId = randomUUID();
  counts.admit({ deliveryId, turn: outcome }, caller, evidence);
  counts.complete({ deliveryId, turn: outcome }, caller);
};
const complete = () => {
  const counts = new Contributions(0);
  for (const caller of callers) {
    record(counts, turn, caller, directory);
  }
  return counts;
};
const withheld = {
  bucket: 0,
  witnessVersion: 1,
  poolSafe: false,
  teams: [],
  segments: false,
  cells: [],
};

test("an observed idle interval is complete without certifying any group", () => {
  assert.deepEqual(new Contributions(0).certificate(0), {
    ...withheld,
    segments: true,
  });
});

test("three distinct owners qualify without revealing owners or directory evidence", () => {
  const counts = new Contributions(0);
  for (const caller of [
    "first-owner",
    "second-owner",
    "first-owner",
    "second-owner",
  ]) {
    record(counts, turn, caller, directory);
  }
  assert.deepEqual(counts.certificate(0), withheld);
  record(counts, turn, "third-owner", directory);
  record(counts, turn, "third-owner", directory);
  const certificate = counts.certificate(0);
  const expected = {
    bucket: 0,
    witnessVersion: 1,
    poolSafe: true,
    teams: [cell.team],
    segments: true,
    cells: [cell],
  };
  assert.deepEqual(readSeal(certificate), expected);
  assert.deepEqual(
    Object.keys(certificate).toSorted(),
    Object.keys(expected).toSorted()
  );
});

test("a pool witness cannot certify either of two small teams", () => {
  const counts = new Contributions(0);
  record(counts, turn, "first-owner", directory);
  record(counts, turn, "second-owner", directory);
  record(counts, { ...turn, team: "beta" }, "third-owner", directory);
  assert.deepEqual(counts.certificate(0), { ...withheld, poolSafe: true });
});

test("each team, provider and model combination needs its own witnesses", () => {
  const counts = complete();
  const other = { ...turn, team: "beta" };
  record(counts, other, "first-owner", directory);
  assert.deepEqual(counts.certificate(0), {
    bucket: 0,
    witnessVersion: 1,
    poolSafe: true,
    teams: ["alpha"],
    segments: false,
    cells: [cell],
  });
  for (const caller of callers) {
    record(counts, other, caller, directory);
  }
  for (const change of [{ model: "two" }, { provider: "other" }]) {
    const target = { ...turn, ...change };
    record(counts, target, "first-owner", directory);
    record(counts, target, "second-owner", directory);
    const partial = readSeal(counts.certificate(0));
    assert.deepEqual(partial.teams, ["alpha", "beta"]);
    assert.equal(partial.segments, false);
    assert.equal(
      partial.cells?.some(
        (c) => c.provider === target.provider && c.model === target.model
      ),
      false
    );
    record(counts, target, "third-owner", directory);
    assert.equal(counts.certificate(0).segments, true);
  }
  assert.deepEqual(counts.certificate(0).cells, [
    cell,
    { ...cell, team: "beta" },
    { ...cell, model: "two" },
    { ...cell, provider: "other" },
  ]);
});

test.each([false, true])(
  "another quarter cannot supply or revoke a witness, arriving first = %s",
  (first) => {
    const counts = new Contributions(0);
    const other = { ...turn, bucket: quarter };
    if (first) {
      record(counts, other, "other-owner", directory);
    }
    record(counts, turn, "first-owner", directory);
    record(counts, turn, "second-owner", directory);
    if (!first) {
      record(counts, other, "other-owner", directory);
    }
    assert.deepEqual(counts.certificate(0), withheld);
    record(counts, turn, "third-owner", directory);
    assert.deepEqual(counts.certificate(0), complete().certificate(0));
    assert.deepEqual(counts.certificate(quarter), {
      ...withheld,
      bucket: quarter,
    });
  }
);

test.each([
  undefined,
  { ...directory, directoryRevision: undefined },
  { ...directory, directoryRevision: -1 },
  { ...directory, directoryRevision: 0.1 },
  { ...directory, directoryRevision: Number.MAX_SAFE_INTEGER + 1 },
  { ...directory, directoryHistory: undefined },
  { ...directory, directoryHistory: "A".repeat(64) },
  { ...directory, directoryHistory: "a".repeat(63) },
])(
  "unusable directory %# cannot certify even with three distinct callers",
  (evidence) => {
    const counts = new Contributions(0);
    for (const caller of callers) {
      record(counts, turn, caller, evidence);
    }
    assert.deepEqual(counts.certificate(0), withheld);
  }
);

test("invalid evidence still records the presence of a sparse cell", () => {
  const counts = complete();
  record(counts, { ...turn, model: "other" }, "fourth-owner", undefined);
  assert.deepEqual(counts.certificate(0), {
    ...complete().certificate(0),
    segments: false,
  });
});

test("each group qualifies within its own directory, with no cross-directory credit", () => {
  const counts = new Contributions(0);
  const other = { ...turn, model: "other" };
  const next = { ...directory, directoryRevision: 1 };
  for (const caller of callers) {
    record(counts, turn, caller, directory);
  }
  record(counts, other, "one", next);
  record(counts, other, "two", next);
  record(counts, other, "three", directory);
  assert.deepEqual(counts.certificate(0).cells, [cell]);
  record(counts, other, "three", next);
  assert.deepEqual(counts.certificate(0).cells, [
    cell,
    { ...cell, model: "other" },
  ]);
});

test("a cell with only denied attempts prevents complete segmentation", () => {
  const counts = complete();
  for (const caller of callers) {
    record(
      counts,
      { ...turn, model: "other", status: "denied" },
      caller,
      directory
    );
  }
  const seal = counts.certificate(0);
  assert.deepEqual(seal.cells, [cell]);
  assert.equal(seal.segments, false);
});

test("a settlement can use its admission only once, even after a mismatch", () => {
  const counts = new Contributions(0);
  record(counts, turn, "first", directory);
  record(counts, turn, "second", directory);
  const delivery = { deliveryId: randomUUID(), turn };
  assert.equal(counts.admit(delivery, "third", directory), true);
  assert.equal(counts.complete(delivery, "fourth"), false);
  assert.equal(counts.complete(delivery, "third"), false);
  assert.deepEqual(counts.certificate(0), withheld);
});
