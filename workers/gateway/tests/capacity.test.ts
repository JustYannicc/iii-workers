import assert from "node:assert/strict";

import { call, memoryState } from "iii-effect";
import { test } from "vitest";

import { runwayOf } from "../src/capacity.ts";
import type { CapacitySample, SampledAccount } from "../src/capacity.ts";
import { capacityRunway, capacitySample } from "../src/contracts.ts";
import { list } from "./balance-fixtures.ts";
import { FIXTURE_NOW } from "./fixtures.ts";
import { harness } from "./harness.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const at = (hoursFromNow: number) =>
  new Date(NOW + hoursFromNow * HOUR).toISOString();

const claude = (
  index: string,
  usedPercent: number,
  resetsAt: string,
  available = true
): SampledAccount => ({
  available,
  index,
  kind: "claude",
  label: `claude-${index}`,
  resetsAt,
  usedPercent,
});

const sample = (
  hoursFromNow: number,
  ...accounts: SampledAccount[]
): CapacitySample => ({
  accounts,
  at: NOW + hoursFromNow * HOUR,
});

test("with fewer than 20 minutes of readings the runway is unknown", () => {
  const runway = runwayOf(
    [sample(-0.1, claude("a", 50, at(48))), sample(0, claude("a", 51, at(48)))],
    "claude",
    NOW,
    3
  );
  assert.equal(runway.status, "unknown");
  assert.equal(runway.reason, "not enough samples yet");
  assert.equal(runway.leftPercent, 49);
});

test("the accounts run dry before the next reset: the time, and when a window comes back", () => {
  // a goes from 50% to 80% in an hour: 30 points an hour, 20 left, so dry in 40 minutes; b is
  // refused until its window resets in two hours.
  const runway = runwayOf(
    [
      sample(-1, claude("a", 50, at(48)), claude("b", 100, at(2), false)),
      sample(0, claude("a", 80, at(48)), claude("b", 100, at(2), false)),
    ],
    "claude",
    NOW,
    3
  );
  assert.equal(runway.status, "runs-dry");
  assert.equal(runway.pacePercentPerHour, 30);
  assert.equal(runway.leftPercent, 20);
  assert.equal(runway.dryAt, at(40 / 60));
  assert.equal(runway.backAt, at(2));
});

test("a window that resets first gives its used share back, and the runway goes past it", () => {
  // 10 points an hour, 40 left: dry in 4 hours, but b's 100 come back after 2 hours, leaving
  // 20 + 100 = 120 then, which lasts 12 hours more.
  const runway = runwayOf(
    [
      sample(-1, claude("a", 50, at(48)), claude("b", 100, at(2), false)),
      sample(0, claude("a", 60, at(48)), claude("b", 100, at(2), false)),
    ],
    "claude",
    NOW,
    3
  );
  assert.equal(runway.status, "runs-dry");
  assert.equal(runway.dryAt, at(14));
});

test("a reset between two readings is not counted as use, and no use lasts", () => {
  const runway = runwayOf(
    [
      sample(-1, claude("a", 90, at(-0.5))),
      sample(0, claude("a", 5, at(167.5))),
    ],
    "claude",
    NOW,
    3
  );
  assert.equal(runway.status, "lasts");
  assert.equal(runway.pacePercentPerHour, 0);
});

test("readings older than the pace's hours are not read", () => {
  const runway = runwayOf(
    [
      sample(-10, claude("a", 10, at(48))),
      sample(-1, claude("a", 60, at(48))),
      sample(0, claude("a", 60, at(48))),
    ],
    "claude",
    NOW,
    3
  );
  assert.equal(runway.samples, 2);
  assert.equal(runway.status, "lasts");
});

test("the gateway keeps a reading of every account and the runway reads it", async () => {
  // One state for both calls: the reading the first keeps is what the second reads.
  const stub = harness(
    { "auth-files": { body: list() } },
    { state: memoryState() }
  );
  const sampled = await stub.run(call(capacitySample, {}));
  assert.ok(sampled._tag === "Success");
  assert.ok(sampled.success.accounts > 0);
  const read = await stub.run(call(capacityRunway, {}));
  assert.ok(read._tag === "Success");
  assert.ok(read.success.kinds.length > 0);
  for (const kind of read.success.kinds) {
    assert.equal(kind.samples, 1);
    assert.equal(kind.status, "unknown");
    assert.ok(kind.accounts.length > 0);
  }
});

/** What the runway says a single Codex account with these headers has left, in percent. */
const leftOf = async (signals: Readonly<Record<string, string>>) => {
  const [first] = list().files;
  assert.ok(first !== undefined);
  const codex = {
    ...first,
    provider: "codex",
    quota: { ...first.quota, signals },
  };
  const stub = harness(
    { "auth-files": { body: { files: [codex] } } },
    { state: memoryState() }
  );
  const sampled = await stub.run(call(capacitySample, {}));
  assert.equal(sampled._tag, "Success");
  const read = await stub.run(call(capacityRunway, {}));
  assert.ok(read._tag === "Success");
  return read.success.kinds[0]?.leftPercent;
};

test("the runway goes by a Codex account's own week, whatever order the headers come in", async () => {
  const reset = String(Math.floor(FIXTURE_NOW / 1000) + 172_800);
  const week = (name: string, used: string) => ({
    [`x-codex-${name}-reset-at`]: reset,
    [`x-codex-${name}-used-percent`]: used,
    [`x-codex-${name}-window-minutes`]: "10080",
  });
  const own = week("secondary", "90");
  const models = week("bengalfox-secondary", "5");
  assert.deepEqual(
    await Promise.all([
      leftOf({ ...own, ...models }),
      leftOf({ ...models, ...own }),
    ]),
    [10, 10]
  );
  // An account without a reading of its own counts as used up here, so the runway errs early.
  assert.equal(await leftOf(models), 0);
});
