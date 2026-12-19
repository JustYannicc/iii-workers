import assert from "node:assert/strict";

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
  status: "interrupted",
  final: true,
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite: null,
  actualUsd: null,
  latencyMs: null,
  waitMs: 0,
  generationMs: null,
  peakStreams: 1,
});
const readSeal = Schema.decodeUnknownSync(Seal, { onExcessProperty: "error" });
const complete = () => {
  const counts = new Contributions();
  for (const caller of callers) {
    counts.add(turn, caller, directory);
  }
  return counts;
};
const withheld = {
  bucket: 0,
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
    counts.add(turn, caller, directory);
  }
  assert.deepEqual(counts.certificate(0), withheld);
  counts.add(turn, "third-owner", directory);
  counts.add(turn, "third-owner", directory);
  const snapshot = counts.snapshot(0, directoryMarker());
  const expected = {
    bucket: 0,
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
  counts.add(turn, "first-owner", directory);
  counts.add(turn, "second-owner", directory);
  counts.add({ ...turn, team: "beta" }, "third-owner", directory);
  assert.deepEqual(counts.certificate(0), { ...withheld, poolSafe: true });
});

test("each team, provider and model combination needs its own witnesses", () => {
  const counts = complete();
  const other = { ...turn, team: "beta" };
  counts.add(other, "first-owner", directory);
  assert.deepEqual(counts.certificate(0), {
    bucket: 0,
    poolSafe: true,
    teams: ["alpha"],
    segments: false,
    cells: [cell],
  });
  for (const caller of callers) {
    counts.add(other, caller, directory);
  }
  for (const change of [{ model: "two" }, { provider: "other" }]) {
    const target = { ...turn, ...change };
    counts.add(target, "first-owner", directory);
    counts.add(target, "second-owner", directory);
    const partial = readSeal(counts.certificate(0));
    assert.deepEqual(partial.teams, ["alpha", "beta"]);
    assert.equal(partial.segments, false);
    assert.equal(
      partial.cells?.some(
        (c) => c.provider === target.provider && c.model === target.model
      ),
      false
    );
    counts.add(target, "third-owner", directory);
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
      counts.add({ ...turn, team: "other" }, "another-owner", changed);
      for (const caller of callers) {
        counts.add(turn, caller, directory);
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
    counts.add(turn, caller, directory);
    assert.deepEqual(counts.certificate(0), withheld);
  }
  const counts = complete();
  const mark = directoryMarker();
  assert.deepEqual(counts.snapshot(quarter, mark), {
    certificate: { ...withheld, bucket: quarter },
    directory: undefined,
  });
  counts.add({ ...turn, bucket: quarter }, "another-owner", directory);
  assert.deepEqual(counts.certificate(0), withheld);
});

test("only consecutive matching directories share a local marker", () => {
  const mark = directoryMarker();
  const read = (history: string) => {
    const counts = new Contributions();
    counts.add(turn, "first-owner", {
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
