// What a real Codex pool can lack for a minute, and when its periods begin.
import assert from "node:assert/strict";

import { test } from "vitest";

import { bridgeReadings } from "../src/bridged-readings.ts";
import { recapture } from "../src/capture-format.ts";
import {
  inventory,
  limit,
  noReset,
  session,
  week,
} from "../src/claude-inventory.ts";
import { replayClaude } from "../src/claude-replay.ts";
import { measureUsage } from "../src/claude-usage.ts";
import { gaugeView, observation } from "../src/gauge-projection.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import type { Reading } from "../src/readings.ts";
import { bookedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const people = 5;

const codex = (
  at: number,
  account: string,
  used: readonly [number, number],
  ends: readonly [number | null, number | null]
): Route => {
  const full = route(at, used, account, "one");
  return {
    ...full,
    provider: "codex",
    windows: full.windows.map(({ claudeWindow: _name, ...w }, i) => ({
      ...w,
      resetAt: ends[i] ?? null,
    })),
  };
};

const framesOf = (history: readonly Reading[]) => {
  const latest = history.at(-1);
  assert.ok(latest);
  const inspect = inventory(latest, "codex");
  assert.ok(!("reason" in inspect));
  return history.map((row) => {
    const frame = inspect(row, 1);
    assert.ok(!("reason" in frame));
    return frame;
  });
};

// The minute in which the joined five hours of an account end.
const joinedEnd = (account: "a" | "b", i: number) => {
  const first = account === "a" ? 120 : 300;
  return i < first ? first : first + 300 * (1 + Math.floor((i - first) / 300));
};

// Two accounts with five hours that follow each other at fixed times, whatever
// anybody does. A clock that starts with use would find room that is not there.
test("joined periods need the third account that a clock by use would save", () => {
  const work = new Map([
    [360, 800],
    [450, 6000],
    [690, 6000],
  ]);
  const last = { a: 0, b: 0 };
  const spent = { a: 0, b: 0 };
  const weekly = { a: 0, b: 0 };
  const history = Array.from({ length: 800 }, (_, i) => {
    const at = start + i * minute;
    const routes = (["a", "b"] as const).map((account) => {
      const until = joinedEnd(account, i);
      if (until !== last[account]) {
        last[account] = until;
        spent[account] = 0;
      }
      const busy = i === 690 ? "b" : "a";
      const used = account === busy ? (work.get(i) ?? 0) : 0;
      spent[account] += used;
      weekly[account] += used / 8;
      return codex(
        at,
        account,
        [spent[account], weekly[account]],
        [start + until * minute, start + week]
      );
    });
    return sample(at, routes);
  });
  const usage = measureUsage(
    framesOf(history),
    [{ from: start, to: start + 799 * minute + 1 }],
    () => 1
  );
  assert.ok(!("reason" in usage));
  const fits = (accountCount: number, byUse: boolean) =>
    replayClaude(
      usage.steps,
      {
        accountCount,
        headcount: 2,
        peaks: [],
        provider: "codex",
        reserve: 0,
        sharedCapacity: false,
        weeklyDemand: 0,
      },
      0,
      () => byUse
    ) === null;
  assert.deepEqual(
    [fits(2, true), fits(2, false), fits(3, false)],
    [true, false, true]
  );
});

const dialOf = (history: readonly Reading[]) => {
  const evidence = evidenceFor(
    history,
    people,
    "codex",
    history[0]?.routes[0]?.account
  );
  const [row] = gaugeView(prepareCapacity(evidence, [], true)).providers;
  assert.ok(row);
  assert.ok("sparePercent" in row, JSON.stringify(row));
  return row.sparePercent;
};

const pool = {
  accounts: 2,
  ages: [0, 71_000],
  booked: 0,
  busy: 0.25,
  joined: true,
  provider: "codex",
  real: 20,
  weeks: 2,
} as const satisfies BookedPool;

// Each second is one place where a period can end between an answer and its
// capture, also when the calendar week opens or closes.
test.each([0, 1, 2, 12, 23, 34, 45, 56])(
  "a pool whose periods end at second %i of a minute keeps its figures",
  (second) => {
    const history = bookedPool({
      ...pool,
      sessionEnds: second * 1000,
      // The recorder starts with the second capture before the first week.
      weekEnds: (second > 1 ? -minute : 0) + second * 1000,
    });
    const spare = dialOf(history);
    // The same work leaves the same, but for what is estimated at an end.
    assert.ok(spare >= 70 && spare <= 72, `${spare}`);
  }
);

const holdFirst = (row: Reading): Reading => {
  const first = row.routes[0]?.account;
  return recapture(
    row,
    row.routes.map((r) => (r.account === first ? { ...r, healthy: false } : r)),
    new Map()
  );
};

test("an account that waits after a refusal costs no figures", () => {
  const history = bookedPool({ ...pool, accounts: 3 });
  const held = history.map((row, i) =>
    i % 3000 === 1500 ? holdFirst(row) : row
  );
  assert.equal(dialOf(held), dialOf(history));
});

test("without an answer a second missing minute stays missing", () => {
  const first = start + minute - 20_000;
  const second = start + 2 * minute - 20_000;
  const rows = [0, 1, 2].map((i) => {
    const at = start + i * minute;
    const own = codex(at, "a", [5000, 1000], [first, second]);
    return sample(at, [
      i === 0
        ? own
        : {
            ...own,
            connected: false,
            healthy: false,
            unavailable: true as const,
            windows: [],
          },
    ]);
  });
  assert.deepEqual(
    bridgeReadings(rows, ["codex"]).map((r) => r.routes[0]?.windows.length),
    [2, 2, 0]
  );
});

test("a dial lasts until the next capture is due, and no longer", () => {
  for (const provider of ["claude", "codex"]) {
    const at = start + minute;
    const own = codex(at - 71_000, "a", [0, 1000], [null, start + week]);
    const row = sample(at, [
      provider === "codex"
        ? own
        : { ...route(at - 71_000, [0, 1000], "a", "one") },
    ]);
    const shown = (now: number) =>
      "expiresAt" in observation({ inventoryNow: row, now }, provider);
    assert.equal(shown(at + 60_000), true);
    assert.equal(shown(at + 85_999), true);
    assert.equal(shown(at + 86_000), false);
  }
});

test("a Codex limit nobody has used is whole and has no date", () => {
  const [frame] = framesOf([
    sample(start, [codex(start, "a", [0, 100], [null, start + week])]),
  ]);
  assert.ok(frame);
  const [slot] = frame.slots;
  const five = slot?.counters.find((c) => c.name === "five_hour");
  assert.ok(five);
  assert.deepEqual(frame.values.slice(five.offset + 1, five.offset + 4), [
    limit,
    0,
    noReset,
  ]);
  assert.equal(five.period, session);
});
