import assert from "node:assert/strict";

import { call, memoryState } from "iii-effect";
import { deviceQueue } from "iii-effect-adapters/testing/device-notice";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { runwayOf } from "../src/capacity.ts";
import type { CapacitySample, SampledAccount } from "../src/capacity.ts";
import { capacityRunway, capacitySample } from "../src/contracts.ts";
import { list } from "./balance-fixtures.ts";
import { FIXTURE_NOW } from "./fixtures.ts";
import { harness, instance } from "./harness.ts";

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

test("a sample leaves out who nobody can use, and says how many warnings it gave", async () => {
  const memory = memoryState();
  const written: string[] = [];
  const state: typeof memory = (id, payload) => {
    if (id === stateSet.id) {
      written.push(JSON.stringify(payload));
    }
    return memory(id, payload);
  };
  const [entry] = list().files;
  const stub = harness(
    {
      "auth-files": {
        body: {
          files: [
            { ...entry, auth_index: "on" },
            { ...entry, auth_index: "again" },
            { ...entry, auth_index: "off", disabled: true },
            {
              ...entry,
              auth_index: "signed-out",
              unavailable: true,
              cooldowns: [],
            },
          ],
        },
      },
    },
    { state }
  );
  const sampled = await stub.run(call(capacitySample, {}));
  assert.ok(sampled._tag === "Success");
  const [event] = await stub.eventsOf(capacitySample.id);
  assert.deepEqual(event?.gateway, {
    capacity: { accounts: 4, instances: 1, warned: 0 },
  });
  const said = (part: RegExp) =>
    written.flatMap((text) => text.match(part) ?? []).length;
  // The one turned off, the one signed out and the second one of one subscription.
  assert.equal(said(/\\*"out\\*":true/gu), 3);
  assert.equal(said(/\\*"long\\*":\{/gu), 4);
});

test("a sample tells of accounts that are used up, also where another instance cannot be read", async () => {
  const { layer: notify, queue } = deviceQueue();
  const [entry] = list().files;
  assert.ok(entry);
  const spent = {
    ...entry,
    quota: {
      ...entry.quota,
      signals: {
        "Anthropic-Ratelimit-Unified-7d-Reset": String(
          Math.floor(Date.now() / 1000) + 86_400
        ),
        "Anthropic-Ratelimit-Unified-7d-Status": "rejected",
        "Anthropic-Ratelimit-Unified-7d-Utilization": "1",
      },
    },
  };
  const away = { ...instance, name: "away", url: "https://away.example.com" };
  const stub = harness(
    {},
    {
      instances: [instance, away],
      notify,
      respond: ({ url }) =>
        url.origin === instance.url
          ? { body: { files: [spent] } }
          : "unreachable",
      state: memoryState(),
    }
  );
  const sampled = await stub.run(call(capacitySample, {}));
  assert.equal(sampled._tag, "Failure");
  assert.deepEqual(
    queue.handed.map(({ title, urgency }) => [title, urgency]),
    [["Claude on main: weekly limit used up", "urgent"]]
  );
});

test("a proxy that started again with a hold alone is not told of under another name", async () => {
  const { layer: notify, queue } = deviceQueue();
  const [entry] = list().files;
  assert.ok(entry);
  const until = Math.floor(Date.now() / 1000) + 7200;
  const held = {
    ...entry,
    cooldowns: [
      {
        reason: "credential_quota",
        remaining_seconds: 7200,
        retry_at: new Date(until * 1000).toISOString(),
        scope: "credential",
      },
    ],
    unavailable: true,
  };
  const signals = {
    "Anthropic-Ratelimit-Unified-5h-Reset": String(until),
    "Anthropic-Ratelimit-Unified-5h-Status": "rejected",
    "Anthropic-Ratelimit-Unified-5h-Utilization": "1",
    "Anthropic-Ratelimit-Unified-7d-Reset": String(until + 86_400),
    "Anthropic-Ratelimit-Unified-7d-Status": "allowed",
    "Anthropic-Ratelimit-Unified-7d-Utilization": "0.3",
  };
  const state = memoryState();
  for (const quota of [
    { ...entry.quota, signals },
    { ...entry.quota, signals: {} },
  ]) {
    const stub = harness(
      { "auth-files": { body: { files: [{ ...held, quota }] } } },
      { notify, state }
    );
    // oxlint-disable-next-line no-await-in-loop -- the second reading follows on the first.
    const sampled = await stub.run(call(capacitySample, {}));
    assert.equal(sampled._tag, "Success");
  }
  assert.deepEqual(
    queue.handed.map(({ title }) => title),
    ["Claude: 5-hour limit used up"]
  );
});
