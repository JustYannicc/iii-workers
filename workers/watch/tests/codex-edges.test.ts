// What a real Codex pool can lack for a minute, and when its periods begin.
import assert from "node:assert/strict";

import { test } from "vitest";

import { bridgeReadings } from "../src/bridged-readings.ts";
import { openCapture, recapture, withResets } from "../src/capture-format.ts";
import { packCapture } from "../src/capture-layout.ts";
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
import { gaugePlan, reuseGauges } from "../src/gauge-reuse.ts";
import { trackHolds } from "../src/held-accounts.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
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

// Weeks of the two accounts end at fixed times, 0.4 of a week apart from each
// other. The second large request of the first account needs a third account.
// With a clock by use it would seem to fit.
const lumpy = (waits: "always" | "once" | "never") => {
  const step = 110_000;
  const spent = { a: [0, 0], b: [0, 0] };
  const ends = { a: [0, 0], b: [0, 0] };
  const requests = [
    [1.2, 640],
    [1.5, 4800],
    [2.3, 4800],
  ] as const;
  let last = start - step;
  return Array.from({ length: Math.ceil((3 * week) / step) + 5 }, (_, i) => {
    const at = start + i * step;
    const now = requests.find(
      ([when]) => start + when * week > last && start + when * week <= at
    );
    last = at;
    const routes = (["a", "b"] as const).map((account) => {
      const own = spent[account];
      const until = ends[account];
      const origin = start + (account === "a" ? 0.4 : 0) * week;
      const weekEnd = origin + week * (1 + Math.floor((at - origin) / week));
      own[1] = weekEnd === until[1] ? (own[1] ?? 0) : 0;
      until[1] = weekEnd;
      // Zero stands for five hours that wait for their first use.
      if (at >= (until[0] ?? 0)) {
        const first = start + 1.2 * week;
        const joins = waits === "never" || (waits === "once" && at >= first);
        until[0] = joins
          ? start + session * (1 + Math.floor((at - start) / session))
          : 0;
        own[0] = 0;
      }
      if (now) {
        until[0] = until[0] === 0 ? at + session : (until[0] ?? 0);
        own[0] = (own[0] ?? 0) + 1000;
        own[1] = (own[1] ?? 0) + now[1];
      }
      return codex(
        at,
        account,
        [own[0] ?? 0, own[1] ?? 0],
        [until[0] === 0 ? at + session : (until[0] ?? 0), weekEnd]
      );
    });
    return sample(at, routes);
  });
};

test.each(["always", "once", "never"] as const)(
  "weeks at fixed times get the account they need when five hours wait %s",
  (waits) => {
    const history = lumpy(waits);
    const evidence = evidenceFor(history, people, "codex", "a");
    const { request, verify } = prepareCapacity(evidence, [], false, true);
    const [stage] = projectCapacity(request, verify, "exhausted").stages;
    const [row] = stage?.providers ?? [];
    assert.equal(row?.required, 3, row?.reason ?? "");
  }
);

const moving: BookedPool = {
  accounts: 2,
  ages: [0, 71_000],
  booked: 0,
  busy: 0.25,
  provider: "codex",
  real: 20,
  weeks: 2,
};

test("dates of one period a few seconds apart keep the figures", () => {
  const history = bookedPool(moving);
  const apart = history.map((row, i) =>
    i % 7 === 0
      ? withResets(row, "codex", (_bucket, resetAt) => resetAt + 1000)
      : row
  );
  assert.equal(dialOf(apart), dialOf(history));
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

// Whether waiting this long, in minutes, is too long for the plan.
const tooLong = (
  left: number,
  waits: (i: number) => boolean,
  count: number
) => {
  const history = Array.from({ length: count + 1 }, (_, i) => {
    const at = start + i * minute;
    const own = codex(
      at,
      "a",
      [limit - left, 1000],
      [start + session, start + week]
    );
    // The last reading has to be a usual one.
    return sample(at, [{ ...own, healthy: i === count || !waits(i) }]);
  });
  const judge = trackHolds();
  return framesOf(history).map(judge).includes(true);
};

test("a wait with an empty limit is usual, however long", () => {
  assert.equal(
    tooLong(0, () => true, 299),
    false
  );
  assert.equal(
    tooLong(99, () => true, 299),
    false
  );
});

test("a wait with room in every limit counts for ten minutes and an hour a day", () => {
  assert.equal(
    tooLong(5000, (i) => i < 10, 60),
    false
  );
  assert.equal(
    tooLong(5000, (i) => i < 11, 60),
    true
  );
  assert.equal(
    tooLong(5000, (i) => i % 20 < 4, 299),
    false
  );
  assert.equal(
    tooLong(5000, (i) => i % 20 < 5, 299),
    true
  );
});

test("a failed read that looks connected is filled for two minutes at most", () => {
  const ends = start + 2 * minute - 10_000;
  const rows = [0, 1, 2, 3].map((i) => {
    const at = start + i * minute;
    const own = codex(at - 20_000, "a", [5000, 1000], [ends, start + week]);
    return sample(at, [
      i === 0
        ? own
        : {
            ...own,
            healthy: false,
            unavailable: true as const,
            windows: [],
          },
    ]);
  });
  assert.deepEqual(
    bridgeReadings(rows, ["codex"]).map((r) => r.routes[0]?.windows.length),
    [2, 2, 2, 0]
  );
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

// A failed capture as it is stored now, packed, and as older ones were.
const failedAt = (at: number, packed: boolean): Reading =>
  packed
    ? openCapture(
        packCapture({ at, regular: true, routes: [], unavailable: true }),
        []
      )
    : { at, regular: true, routes: [], unavailable: true };

test.each([true, false])(
  "a failed capture before the plan keeps the dial's reuse (packed: %s)",
  (packed) => {
    const history = bookedPool({ ...pool, weeks: 3 });
    // The next minute lacks an account, so only the plan's own rows match.
    const at = history.findIndex(
      (row, i) =>
        row.at > start + 2 * week + 60 * minute &&
        row.routes.some((r) => r.windows.length === 0) &&
        history[i - 1]?.routes.every((r) => r.windows.length > 0) === true
    );
    const known = history.slice(0, at);
    const evidence = evidenceFor(
      known,
      people,
      "codex",
      known[0]?.routes[0]?.account
    );
    const { policy, roster } = evidence;
    const context = (now: number) => ({
      now,
      policy,
      roster: { ...roster, cutoff: null },
    });
    const plan = gaugePlan(
      gaugeView(prepareCapacity(evidence, [], true)),
      context(evidence.now),
      known.at(-1)
    );
    const [before, last, next] = history.slice(at - 2, at + 1);
    assert.ok(before && last && next);
    const again = reuseGauges(plan, context(next.at), [
      failedAt(before.at, packed),
      last,
      next,
    ]);
    assert.equal(again?.projectedAt, evidence.now);
  }
);

test("an account that waits right now is the reason for no count", () => {
  const history = bookedPool(pool);
  const last = history.at(-1);
  assert.ok(last);
  const evidence = evidenceFor(
    [...history.slice(0, -1), holdFirst(last)],
    people,
    "codex",
    last.routes[1]?.account
  );
  const { request, verify } = prepareCapacity(evidence, [], false, true);
  const [stage] = projectCapacity(request, verify, "exhausted").stages;
  assert.equal(
    stage?.providers[0]?.reason,
    "Restore disconnected accounts before sizing more capacity"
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
