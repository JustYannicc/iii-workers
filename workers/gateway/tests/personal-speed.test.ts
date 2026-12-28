import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, memoryState } from "iii-effect";
import { stateList } from "iii-effect/state";
import { test } from "vitest";

import { BALANCE_SCOPE } from "../src/balance-store.ts";
import { CAPACITY_SCOPE } from "../src/capacity-store.ts";
import { CapacitySampleSchema, runwayOf } from "../src/capacity.ts";
import {
  accountsList,
  capacitySample,
  capacityRunway,
  PersonalSpeed,
} from "../src/contracts.ts";
import { makeDialMeters, personalPace } from "../src/personal-speed.ts";
import type { Sample } from "../src/personal-speed.ts";
import { sampleList } from "../ui/fixtures/sample.ts";
import { harness } from "./harness.ts";

const personalSpeeds = (...args: Parameters<typeof personalPace>) =>
  personalPace(...args).speeds;

const now = Date.UTC(2026, 11, 1, 18);
const minute = 60_000;
const at = (minutes: number) => now + minutes * minute;
const weekly = at(4 * 24 * 60);
const session = at(60);

const reading = (offset: number, used: number, short = true): Sample => {
  const time = at(offset);
  const meter = { at: time, reset: weekly, used };
  return {
    at: time,
    meters: [
      {
        index: "a",
        kind: "codex",
        weekly: meter,
        ...(short && { session: { ...meter, reset: session } }),
      },
    ],
  };
};

const previous = Array.from({ length: 19 }, (_, i) =>
  reading(-190 + i * 10, 1000 + 50 * i)
);
const live = (rate: number, short = true) =>
  Array.from({ length: 6 }, (_, i) =>
    reading(i - 5, 2000 + rate * (5 + i), short)
  );

test("a ten-minute burst cannot spend four days of weekly quota in the projection", () => {
  const [speed] = personalSpeeds(live(20, false), previous, now);
  assert.ok(Schema.is(PersonalSpeed)(speed));
  assert.deepEqual(speed, {
    kind: "codex",
    multiple: 4,
    window: "weekly",
    expiresAt: at(10),
    until: at(300),
    percent: 18,
  });
});

test("a five-hour reading stops at the next reset and can run dry before it", () => {
  const [speed] = personalSpeeds(live(20), previous, now);
  assert.deepEqual(speed, {
    kind: "codex",
    multiple: 4,
    window: "session",
    expiresAt: at(10),
    until: session,
    percent: 66,
  });
  const [empty] = personalSpeeds(live(160), previous, now);
  assert.equal(empty?.percent, 0);
  assert.equal(empty?.emptyAt, at(40));
  assert.equal(empty?.multiple, 10);
});

/** The same rows with the resets of some, every second one by default, moved by `by` milliseconds. */
const moved = (
  rows: readonly Sample[],
  by: number,
  isMoved = (i: number) => i % 2 === 1
): Sample[] =>
  rows.map((row, i) => ({
    ...row,
    meters: (row.meters ?? []).map(
      ({ session: short, weekly: long, ...m }) => ({
        ...m,
        ...(short && {
          session: { ...short, reset: short.reset + (isMoved(i) ? by : 0) },
        }),
        ...(long && {
          weekly: { ...long, reset: long.reset + (isMoved(i) ? by : 0) },
        }),
      })
    ),
  }));

test("resets that a vendor states a second later now and then leave the speed as it is", () => {
  for (const short of [true, false]) {
    const rows = live(20, short);
    const speeds = personalSpeeds(rows, previous, now);
    assert.equal(speeds.length, 1);
    assert.deepEqual(
      personalSpeeds(moved(rows, 1000), moved(previous, 1000), now),
      speeds
    );
  }
});

test("a new five-hour window among the live readings gives no speed", () => {
  const rows = live(20);
  assert.deepEqual(
    personalSpeeds(
      moved(rows, 300 * minute, (i) => i >= 3),
      previous,
      now
    ),
    []
  );
});

test("steady work, one spike, recovery and incomplete readings leave the weekly dial alone", () => {
  for (const rows of [
    live(5),
    live(0),
    live(20).slice(1),
    live(20).with(3, reading(-2, 50)),
    live(20).with(2, { at: at(-3) }),
    live(20).with(1, { ...reading(-15, 2000), at: at(-4) }),
    [0, 5, 10, 500, 505, 510].map((amount, i) => reading(i - 5, 2000 + amount)),
  ]) {
    assert.deepEqual(personalSpeeds(rows, previous, now), []);
  }
  for (const past of [[], previous.slice(1), previous.toSpliced(3, 1)]) {
    assert.deepEqual(personalSpeeds(live(20), past, now), []);
  }
  assert.deepEqual(personalSpeeds(live(20), previous, at(10)), []);
});

test("the console reads the proxy's observation time and ignores model windows", () => {
  const [account] = sampleList.accounts;
  assert.ok(account);
  const limits = {
    signals: {},
    observedAt: new Date(at(-1)).toISOString(),
    windows: [
      {
        name: "5h",
        resetsAt: new Date(session).toISOString(),
        usedPercent: 11,
      },
      {
        name: "7d_oi",
        resetsAt: new Date(weekly).toISOString(),
        usedPercent: 45,
      },
      { name: "7d", resetsAt: new Date(weekly).toISOString(), usedPercent: 32 },
    ],
  };
  const entry = {
    ...account,
    enabled: true,
    available: true,
    kind: "claude",
    limits,
  };
  const dialMeters = makeDialMeters();
  const [meter] = dialMeters([entry], "one");
  assert.notEqual(meter?.index, dialMeters([entry], "two")[0]?.index);
  assert.notEqual(
    meter?.index,
    dialMeters([{ ...entry, plan: "other" }], "one")[0]?.index
  );
  assert.deepEqual(meter?.session, { at: at(-1), reset: session, used: 1100 });
  assert.deepEqual(meter?.weekly, { at: at(-1), reset: weekly, used: 3200 });
});

test("previously stored readings still decode and extra counters never affect the runway", () => {
  const old = previous.map(({ at: time }, i) => ({
    at: time,
    accounts: [
      {
        index: "a",
        kind: "codex",
        label: "a",
        available: true,
        usedPercent: i,
        resetsAt: new Date(weekly).toISOString(),
      },
    ],
  }));
  const decode = Schema.decodeUnknownSync(Schema.Array(CapacitySampleSchema));
  assert.deepEqual(decode(old), old);
  const updated = decode(
    old.map((sample, i) => ({ ...sample, meters: previous[i]?.meters }))
  );
  assert.deepEqual(
    runwayOf(updated, "codex", now, 3),
    runwayOf(old, "codex", now, 3)
  );
});

test.each(["same", "replacement", "restart"])(
  "a minute series uses only this worker's active subscription history (%s)",
  async (scenario) => {
    let time = at(-190);
    let percent = 10;
    let email = "first@example.com";
    const state = memoryState();
    const stub = harness(
      {},
      {
        now: () => time,
        state,
        respond: () => ({
          body: {
            files: [
              {
                provider: "codex",
                auth_index: "slot",
                email,
                status: "active",
                quota: {
                  observed_at: new Date(time).toISOString(),
                  signals: {
                    "x-codex-primary-used-percent": String(percent),
                    "x-codex-primary-window-minutes": "300",
                    "x-codex-primary-reset-at": String(session / 1000),
                    "x-codex-secondary-used-percent": "10",
                    "x-codex-secondary-window-minutes": "10080",
                    "x-codex-secondary-reset-at": String(weekly / 1000),
                  },
                },
              },
            ],
          },
        }),
      }
    );
    const history = Effect.gen(function* collect() {
      for (let i = 0; i < 19; i += 1) {
        time = at(-190 + i * 10);
        percent = 10 + i * 0.5;
        yield* TestClock.setTime(time);
        yield* call(capacitySample, {});
      }
    });
    if (scenario === "restart") {
      const saved = await stub.run(history);
      assert.ok(saved._tag === "Success");
    }
    const result = await stub.run(
      Effect.gen(function* read() {
        if (scenario !== "restart") {
          yield* history;
        }
        email =
          scenario === "replacement"
            ? "second@example.com"
            : "FIRST@example.com";
        const rows = [];
        for (let i = 0; i < 6; i += 1) {
          time = at(i - 5);
          percent = 21 + i * 0.2;
          yield* TestClock.setTime(time);
          rows.push(yield* call(accountsList, {}));
        }
        return { rows, runway: yield* call(capacityRunway, {}) };
      })
    );
    assert.ok(result._tag === "Success");
    assert.ok(
      result.success.rows.slice(0, 5).every((row) => row.speeds === undefined)
    );
    const stored = JSON.stringify(
      [CAPACITY_SCOPE, BALANCE_SCOPE].map((scope) =>
        state(stateList.id, { scope })
      )
    );
    assert.match(stored, /meters/u);
    assert.doesNotMatch(stored, /@example/iu);
    assert.deepEqual(result.success.rows[0]?.learningSpeed, ["codex"]);
    const last = result.success.rows.at(-1);
    assert.ok(last);
    if (scenario === "same") {
      assert.equal(last.learningSpeed, undefined);
      assert.equal(last.speeds?.[0]?.multiple, 4);
      assert.equal(last.speeds?.[0]?.percent, 66);
    } else {
      assert.equal(last.speeds, undefined);
      assert.deepEqual(last.learningSpeed, ["codex"]);
    }
    assert.equal(result.success.runway.kinds[0]?.samples, 18);
    assert.equal(stub.seen.length, 25);
  }
);
