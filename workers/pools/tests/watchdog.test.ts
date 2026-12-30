import assert from "node:assert/strict";

import { beforeEach, test, vi } from "vitest";

import { writerWatchdog } from "../src/watchdog.ts";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "performance"],
  });
  return () => {
    vi.useRealTimers();
  };
});

const writer = (drainMs = 90_000) => {
  const exits: number[] = [];
  const guard = writerWatchdog(drainMs, (code) => {
    exits.push(code);
  });
  return { guard, exits };
};

test("TERM covers startup even before there is a lease", () => {
  const { guard, exits } = writer(6000);
  guard.shutdown();
  vi.advanceTimersByTime(9999);
  guard.shutdown();
  assert.deepEqual(exits, []);
  vi.advanceTimersByTime(1);
  assert.deepEqual(exits, [83]);
});

test("renewals keep a planned drain alive without moving its deadline", () => {
  const { guard, exits } = writer();
  guard.confirmed(25_000);
  guard.shutdown();
  for (let i = 0; i < 18; i += 1) {
    vi.advanceTimersByTime(5000);
    guard.confirmed(25_000);
    assert.equal(vi.getTimerCount(), 1);
  }
  vi.advanceTimersByTime(3999);
  assert.deepEqual(exits, []);
  vi.advanceTimersByTime(1);
  assert.deepEqual(exits, [83]);
});

test("a fault shortens a drain and neither a renewal nor another fault postpones exit", () => {
  const { guard, exits } = writer();
  guard.confirmed(25_000);
  guard.shutdown();
  vi.advanceTimersByTime(1000);
  guard.fault();
  vi.advanceTimersByTime(4999);
  guard.confirmed(25_000);
  guard.fault();
  assert.deepEqual(exits, []);
  vi.advanceTimersByTime(1);
  assert.deepEqual(exits, [81]);
});

test("the last confirmed freshness limit beats a later fault or TERM", () => {
  const { guard, exits } = writer();
  guard.confirmed(25_000);
  vi.advanceTimersByTime(24_999);
  guard.fault();
  guard.shutdown();
  assert.deepEqual(exits, []);
  vi.advanceTimersByTime(1);
  assert.deepEqual(exits, [82]);
});

test("a lease reply already past its freshness limit gives no new runway", () => {
  const { guard, exits } = writer();
  guard.confirmed(-1);
  assert.deepEqual(exits, [82]);
});

test("only accepted confirmations declare the armed deadline", () => {
  const deadlines: number[] = [];
  const exits: number[] = [];
  const guard = writerWatchdog(
    90_000,
    (code) => {
      exits.push(code);
    },
    (at) => {
      deadlines.push(at);
    }
  );
  const start = Date.now();
  guard.confirmed(25_000);
  vi.advanceTimersByTime(5000);
  // The timer keeps its time. Only what is told follows the wall clock.
  vi.setSystemTime(start - 3000);
  guard.confirmed(1000);
  assert.deepEqual(deadlines, [start + 25_000, start - 2000]);
  vi.advanceTimersByTime(1000);
  assert.deepEqual(exits, [82]);
  guard.confirmed(25_000);
  assert.equal(deadlines.length, 2);
});
