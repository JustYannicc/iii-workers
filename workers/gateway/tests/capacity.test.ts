import assert from "node:assert/strict";

import { call, memoryState } from "iii-effect";
import { deviceQueue } from "iii-effect-adapters/testing/device-notice";
import { stateGet, stateSet } from "iii-effect/state";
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

test("a reset the vendor states a second earlier or later is the same window, and its use counts", () => {
  // 20 points an hour, 30 left. Read exactly, no two readings here would share a window.
  const second = 1 / 3600;
  const runway = runwayOf(
    [
      sample(-1, claude("a", 50, at(48))),
      sample(-0.5, claude("a", 60, at(48 + second))),
      sample(0, claude("a", 70, at(48 - second))),
    ],
    "claude",
    NOW,
    3
  );
  assert.equal(runway.pacePercentPerHour, 20);
  assert.equal(runway.status, "runs-dry");
  assert.equal(runway.dryAt, at(1.5));
});

test("a new window that is already further used than the old one was is not joined to it", () => {
  // Only the ten points since -0.5 are use of one window: 10 in the hour the readings span.
  const runway = runwayOf(
    [
      sample(-1, claude("a", 20, at(-0.6))),
      sample(-0.5, claude("a", 45, at(4.4))),
      sample(0, claude("a", 55, at(4.4))),
    ],
    "claude",
    NOW,
    3
  );
  assert.equal(runway.pacePercentPerHour, 10);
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

/** A Codex account of which that much of the week is used. */
const codexWeek = (used: number) => {
  const [entry] = list().files;
  assert.ok(entry);
  return {
    ...entry,
    provider: "codex",
    quota: {
      ...entry.quota,
      signals: {
        "x-codex-primary-reset-at": String(FIXTURE_NOW / 1000 + 4 * 86_400),
        "x-codex-primary-used-percent": String(used),
        "x-codex-primary-window-minutes": "10080",
      },
    },
  };
};

test("a reading an hour is kept for the days to come, and the runway forecasts from it", async () => {
  let hour = 0;
  const memory = memoryState();
  let kept = 0;
  const stub = harness(
    {},
    {
      now: () => FIXTURE_NOW + hour * HOUR,
      respond: () => ({ body: { files: [codexWeek(50 + 2 * hour)] } }),
      state: (id, payload) => {
        if (id === stateSet.id && JSON.stringify(payload).includes("trail/")) {
          kept += 1;
        }
        return memory(id, payload);
      },
    }
  );
  for (; hour <= 13; hour += 0.5) {
    // oxlint-disable-next-line no-await-in-loop -- each reading follows on the one before.
    const sampled = await stub.run(call(capacitySample, {}));
    assert.equal(sampled._tag, "Success");
  }
  hour = 13;
  // Every second reading is within the hour of the one before.
  assert.equal(kept, 14);
  const read = await stub.run(call(capacityRunway, { kind: "codex" }));
  assert.ok(read._tag === "Success");
  const readAt = new Date(FIXTURE_NOW + 13 * HOUR).toISOString();
  assert.equal(read.success.readAt, readAt);
  const outlook = read.success.kinds[0]?.outlook;
  // The last hours are kept for six hours alone, so the day's pace comes from the trail.
  assert.deepEqual(outlook?.paces, [3, 24]);
  assert.equal(outlook.status, "runs-out");
  assert.equal(outlook.from, new Date(FIXTURE_NOW + 25 * HOUR).toISOString());
  // An account changed since: nothing is said until it was read again.
  hour = 13.1;
  stub.changes.set("main", FIXTURE_NOW + hour * HOUR);
  const changed = await stub.run(call(capacityRunway, { kind: "codex" }));
  assert.ok(changed._tag === "Success");
  assert.equal(changed.success.kinds[0]?.outlook, undefined);
  assert.equal(changed.success.kinds[0]?.noOutlook, "account-changed");
  hour = 13.2;
  const anew = await stub.run(call(capacitySample, {}));
  assert.equal(anew._tag, "Success");
  const again = await stub.run(call(capacityRunway, { kind: "codex" }));
  assert.ok(again._tag === "Success");
  assert.equal(again.success.kinds[0]?.outlook?.status, "runs-out");
  // Two of the intervals later, ten minutes each, nobody knows any more.
  hour = 13.6;
  const late = await stub.run(call(capacityRunway, { kind: "codex" }));
  assert.ok(late._tag === "Success");
  assert.equal(late.success.kinds[0]?.outlook, undefined);
  assert.equal(late.success.kinds[0]?.noOutlook, "not-read-lately");
});

test("what is over is taken back once every instance had its warnings", async () => {
  const { layer: notify, queue } = deviceQueue();
  const handedBefore: number[] = [];
  queue.whenAskedBack = () => {
    handedBefore.push(queue.handed.length);
  };
  const second = {
    ...instance,
    name: "second",
    url: "https://second.example.com",
  };
  const used = { first: 100, second: 10 };
  const stub = harness(
    {},
    {
      instances: [instance, second],
      notify,
      respond: ({ url }) => ({
        body: {
          files: [
            codexWeek(url.origin === instance.url ? used.first : used.second),
          ],
        },
      }),
      state: memoryState(),
    }
  );
  const before = await stub.run(call(capacitySample, {}));
  assert.equal(before._tag, "Success");
  assert.equal(queue.handed.length, 1);
  // The first has its week back when the second is used up.
  used.first = 10;
  used.second = 100;
  const after = await stub.run(call(capacitySample, {}));
  assert.equal(after._tag, "Success");
  assert.equal(queue.handed.length, 2);
  assert.deepEqual(queue.takenBack, [queue.handed[0]?.deliveryId]);
  assert.deepEqual(handedBefore, [2]);
});

test("days before that cannot be read or kept cost the forecast alone", async () => {
  const { layer: notify, queue } = deviceQueue();
  const memory = memoryState();
  const state: typeof memory = (id, payload) => {
    if (JSON.stringify(payload).includes("trail/")) {
      throw new Error("the state worker refuses");
    }
    return memory(id, payload);
  };
  const stub = harness(
    {},
    {
      instances: [
        instance,
        { ...instance, name: "second", url: "https://second.example.com" },
      ],
      notify,
      respond: () => ({ body: { files: [codexWeek(100)] } }),
      state,
    }
  );
  const sampled = await stub.run(call(capacitySample, {}));
  assert.ok(sampled._tag === "Success");
  assert.equal(sampled.success.instances, 2);
  assert.equal(queue.handed.length, 2);
  const read = await stub.run(call(capacityRunway, { kind: "codex" }));
  assert.ok(read._tag === "Success");
  assert.equal(read.success.kinds[0]?.samples, 1);
  assert.equal(read.success.kinds[0].outlook, undefined);
});

test("a trail that is none is written over with the next reading", async () => {
  const memory = memoryState();
  const written: string[] = [];
  const state: typeof memory = (id, payload) => {
    const said = JSON.stringify(payload);
    if (id === stateGet.id && said.includes("trail/")) {
      return { value: "[{}]" };
    }
    if (id === stateSet.id && said.includes("trail/")) {
      written.push(said);
    }
    return memory(id, payload);
  };
  const stub = harness(
    { "auth-files": { body: { files: [codexWeek(20)] } } },
    { state }
  );
  const sampled = await stub.run(call(capacitySample, {}));
  assert.equal(sampled._tag, "Success");
  assert.equal(written.length, 1);
  assert.match(written.join(""), /used/u);
});
