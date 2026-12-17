import assert from "node:assert/strict";

import { test } from "vitest";

import { arrivals, compare } from "./routing-shadow.ts";

const caller = { team: "blue", caller: "one", session: "same" };

test("replays the same arrivals and conserves turns and quota across both policies", async () => {
  const result = await compare();
  assert.deepEqual(result, await compare());
  for (const { teams, lost, turns } of Object.values(result)) {
    assert.deepEqual(
      turns.map((t) => t.index),
      arrivals.map((_, i) => i)
    );
    assert.equal(lost.length, 5);
    const shared = lost.filter((w) => w.bucket === "pool");
    assert.equal(shared.length, 1);
    assert.equal(shared[0]?.unused, 60);
    for (const stats of teams) {
      const count = arrivals.filter((a) => a.team === stats.team).length;
      assert.equal(stats.served + stats.denied, count);
      assert.equal(stats.totalInput, stats.served * 120);
      assert.ok(stats.cachedInput <= stats.totalInput);
      assert.equal(stats.cacheShare, stats.cachedInput / stats.totalInput);
      assert.equal(shared[0]?.usedByTeam[stats.team], stats.served * 90);
      const charged = lost
        .filter((w) => w.bucket !== "pool")
        .reduce((sum, w) => sum + (w.usedByTeam[stats.team] ?? 0), 0);
      assert.equal(charged, stats.served * 90);
    }
    assert.equal(turns[11]?.refusal, "model_unavailable");
    assert.equal(turns[12]?.refusal, "capacity");
    assert.equal(turns.at(-1)?.refusal, "capacity");
  }
  // Only b is fresh. Affinity left less than one estimate there.
  assert.deepEqual(result.baseline.turns[13]?.accounts, ["b"]);
  assert.equal(result.pinned.turns[13]?.refusal, "capacity");
  assert.deepEqual(
    result.baseline.lost.map((w) => w.unused),
    [150, 150, 330, 330, 60]
  );
  assert.deepEqual(
    result.pinned.lost.map((w) => w.unused),
    [330, 60, 330, 240, 60]
  );
  assert.equal(result.baseline.teams[1]?.cachedInput, 160);
  assert.equal(result.pinned.teams[1]?.cachedInput, 240);
});

test("rotates waiting teams and callers and rejects queue overflow without dispatch", async () => {
  const other = { team: "green", caller: "three" };
  const trace = [
    caller,
    caller,
    caller,
    { ...caller, caller: "two" },
    other,
    other,
    other,
    other,
  ].map((a) => ({ ...a, at: 10 }));
  for (const { turns, teams } of Object.values(await compare(trace))) {
    assert.deepEqual(
      turns.map((t) => t.waitMs),
      [0, 5, 25, 15, 10, 20, 30, 0]
    );
    assert.deepEqual(
      teams.map((t) => t.p95WaitMs),
      [25, 30]
    );
    assert.equal(turns[1]?.refusal, "capacity");
    assert.equal(turns[7]?.refusal, "queue_full");
    assert.deepEqual(turns[7]?.accounts, []);
  }
});

test("keeps identical session strings isolated and counts real cache opportunities without pins", async () => {
  const result = await compare([
    { ...caller, at: 10 },
    { ...caller, caller: "two", at: 100 },
    { ...caller, caller: "three", at: 200 },
    { ...caller, at: 300 },
    { ...caller, at: 41_000 },
  ]);
  assert.deepEqual(
    result.pinned.turns.map((t) => t.accounts),
    [["a"], ["b"], ["a"], ["a"], ["b"]]
  );
  assert.deepEqual(
    result.pinned.turns.map((t) => t.cached),
    [0, 0, 0, 80, 0]
  );
  assert.deepEqual(
    result.baseline.turns.map((t) => t.cached),
    [0, 0, 0, 0, 80]
  );
});

test("charges a definite rejection once as a throttle and queues one fresh selection", async () => {
  const { baseline, pinned } = await compare([
    { ...caller, at: 10 },
    { ...caller, at: 100, reject: "a" },
    { team: "green", caller: "other", at: 100 },
    { team: "green", caller: "next", at: 200 },
  ]);
  assert.deepEqual(baseline.turns[1]?.accounts, ["b"]);
  assert.equal(baseline.teams[0]?.throttled, 0);
  assert.equal(baseline.teams[0]?.p95WaitMs, 0);
  assert.deepEqual(pinned.turns[1]?.accounts, ["a", "b"]);
  assert.equal(pinned.teams[0]?.throttled, 1);
  assert.equal(pinned.teams[0]?.p95WaitMs, 5);
  assert.equal(pinned.teams[0]?.served, 2);
  assert.deepEqual(pinned.turns[3]?.accounts, ["b"]);
  assert.equal(pinned.lost.at(-1)?.unused, 1500 - 4 * 90);
});

test("bills a completion at the reset only in the new window", async () => {
  const { pinned } = await compare([
    { ...caller, at: 10 },
    { ...caller, at: 59_945 },
  ]);
  assert.deepEqual(
    pinned.turns.map((t) => t.accounts),
    [["a"], ["a"]]
  );
  assert.deepEqual(
    pinned.lost.map((w) => w.unused),
    [510, 600, 510, 600, 1320]
  );
});

test("includes time spent in the queue before expiry when a second team arrives", async () => {
  const trace = [
    ...Array.from({ length: 7 }, () => ({ ...caller, at: 1 })),
    ...[7, 12, 17].map((at) => ({ team: "green", caller: "other", at })),
  ];
  for (const { teams, turns } of Object.values(await compare(trace))) {
    assert.equal(turns[6]?.refusal, "queue_full");
    assert.equal(turns[6]?.waitMs, 32);
    assert.equal(teams[0]?.p95WaitMs, 32);
  }
});
