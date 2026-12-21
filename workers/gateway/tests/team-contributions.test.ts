import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Schema } from "effect";
import { quarter, Seal, Turn } from "ledger/contracts";
import { test } from "vitest";

import { Contributions, directoryMarker } from "../src/team/contributions.ts";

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
  const counts = new Contributions();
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
  const snapshot = new Contributions().snapshot(0, directoryMarker());
  assert.deepEqual(snapshot, {
    certificate: { ...withheld, segments: true },
    directory: undefined,
  });
});

test("three distinct owners qualify without revealing owners or directory evidence", () => {
  const counts = new Contributions();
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
  const snapshot = counts.snapshot(0, directoryMarker());
  const expected = {
    bucket: 0,
    witnessVersion: 1,
    poolSafe: true,
    teams: [cell.team],
    segments: true,
    cells: [cell],
  };
  assert.deepEqual(readSeal(snapshot.certificate), expected);
  assert.equal(
    JSON.stringify(snapshot),
    JSON.stringify({ certificate: snapshot.certificate })
  );
  assert.ok(Schema.is(Schema.Symbol)(snapshot.directory));
});

test("a pool witness cannot certify either of two small teams", () => {
  const counts = new Contributions();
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

test("missing or mixed evidence permanently withholds the whole interval", () => {
  for (const changed of [
    undefined,
    { ...directory, directoryRevision: undefined },
    { ...directory, directoryRevision: 1 },
    { ...directory, directoryRevision: -1 },
    { ...directory, directoryRevision: 0.1 },
    { ...directory, directoryRevision: Number.MAX_SAFE_INTEGER + 1 },
    { ...directory, directoryHistory: undefined },
    { ...directory, directoryHistory: "b".repeat(64) },
    { ...directory, directoryHistory: "A".repeat(64) },
    { ...directory, directoryHistory: "a".repeat(63) },
  ]) {
    for (const counts of [new Contributions(), complete()]) {
      record(counts, { ...turn, team: "other" }, "another-owner", changed);
      for (const caller of callers) {
        record(counts, turn, caller, directory);
      }
      assert.deepEqual(counts.snapshot(0, directoryMarker()), {
        certificate: withheld,
        directory: undefined,
      });
    }
  }
});

test("blank owners and other quarters cannot contribute evidence", () => {
  for (const caller of ["", " ", "first-owner "]) {
    const counts = complete();
    record(counts, turn, caller, directory);
    assert.deepEqual(counts.certificate(0), withheld);
  }
  const counts = complete();
  const mark = directoryMarker();
  assert.deepEqual(counts.snapshot(quarter, mark), {
    certificate: { ...withheld, bucket: quarter },
    directory: undefined,
  });
  record(counts, { ...turn, bucket: quarter }, "another-owner", directory);
  assert.deepEqual(counts.certificate(0), withheld);
});

test("only consecutive matching directories share a local marker", () => {
  const mark = directoryMarker();
  const read = (history: string) => {
    const counts = new Contributions();
    record(counts, turn, "first-owner", {
      ...directory,
      directoryHistory: history,
    });
    return counts.snapshot(0, mark).directory;
  };
  const first = read(directory.directoryHistory);
  assert.ok(Schema.is(Schema.Symbol)(first));
  assert.equal(read(directory.directoryHistory), first);
  assert.notEqual(read("b".repeat(64)), first);
  assert.notEqual(read(directory.directoryHistory), first);
  assert.equal(new Contributions().snapshot(0, mark).directory, undefined);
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
