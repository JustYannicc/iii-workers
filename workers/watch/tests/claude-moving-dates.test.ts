// Claude dates the same end a little differently in every answer. Captures from
// before the proxy evened that out have to give what steady dates give.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { test } from "vitest";

import { bridgeReadings } from "../src/bridged-readings.ts";
import { compactCapture, recapture } from "../src/capture-format.ts";
import { refusal } from "../src/claude-inventory.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";
import { evidenceFor, readPool } from "./session-pools.ts";

const second = 1000;
const wholeMinute = (at: number) => Math.ceil(at / minute) * minute - at;

const figuresOf = (history: readonly Reading[]) => {
  const evidence = evidenceFor(history, 6);
  const plan = prepareCapacity(evidence, [], false, true);
  return {
    dial: gaugeView(prepareCapacity(evidence, [], true)),
    plan: projectCapacity(plan.request, plan.verify, "exhausted"),
  };
};

const comparable = ({ dial, plan }: ReturnType<typeof figuresOf>) => ({
  accounts: plan.stages[0]?.providers[0]?.required ?? 0,
  spare: dial.providers.flatMap((p) =>
    "sparePercent" in p ? [p.sparePercent] : []
  )[0],
});

const unreadIn = (row: Reading | undefined) =>
  row?.routes.filter((r) => r.unavailable === true).length ?? 0;

const moves = {
  "a fraction of a second": (i: number, k: number) =>
    ((i * 7919 + k * 104_729) % 1400) - 700,
  "a second to either side": (i: number, k: number) =>
    (((i + k) % 3) - 1) * second,
  "a second late": (i: number, k: number) => ((i + k) % 2) * second,
} as const;

test("A pool whose dates move has the figures of one with steady dates", () => {
  const pool = { accounts: 3, late: wholeMinute, people: 6, weeks: 2 };
  const { history } = readPool(pool);
  const steady = figuresOf(history);
  assert.ok(comparable(steady).accounts > 0);
  assert.ok(steady.dial.providers.some((p) => "sparePercent" in p));
  for (const [name, moved] of Object.entries(moves)) {
    // All a reader of captures gets is the same, so all it says is.
    const other = readPool({ ...pool, moved }).history.findIndex(
      (row, i) =>
        !isDeepStrictEqual(
          compactCapture(row)?.values,
          compactCapture(history[i] ?? row)?.values
        )
    );
    assert.equal(other, -1, name);
  }
  const moved = moves["a fraction of a second"];
  assert.deepEqual(figuresOf(readPool({ ...pool, moved }).history), steady);
});

// Such a capture says that the limit is whole. That must never look like room
// that a pool with steady dates does not have.
test("Captures just after an end that was named late promise no more", () => {
  for (const seed of [1, 2, 3, 4]) {
    const pool = {
      accounts: 2 + seed,
      captured: 300,
      late: wholeMinute,
      people: 6,
      seed,
      weeks: 2,
    };
    const { history } = readPool(pool);
    const late = readPool({ ...pool, moved: (i) => 400 + (i % 5) * 100 });
    const ended = late.history.filter(
      (row, i) => unreadIn(history[i]) > unreadIn(row)
    );
    assert.ok(ended.length > 50, `${ended.length} captures after an end`);
    const steady = comparable(figuresOf(history));
    const moving = comparable(figuresOf(late.history));
    assert.ok(steady.accounts > 0 && moving.accounts > 0);
    assert.ok(steady.spare !== undefined && moving.spare !== undefined);
    assert.ok(moving.accounts >= steady.accounts, `seed ${seed}`);
    assert.ok(moving.spare <= steady.spare, `seed ${seed}`);
  }
});

// A reading up to 45 seconds old is used again, so it can be over a minute old
// in the next capture. Then it comes from before the end that was evened out.
const reused = {
  accounts: 3,
  asked: -5 * second,
  captured: 300,
  late: wholeMinute,
  moved: (i: number) => 400 + (i % 5) * 100,
  people: 6,
  weeks: 2,
};
const endless = (r: Reading["routes"][number]) =>
  r.windows[0]?.resetAt === null;
const endedIn = (row: Reading, account: string) =>
  row.routes.some(
    (r) =>
      r.account === account &&
      r.windows.some((w) => w.resetAt === null && w.observedAt > r.observedAt)
  );
// Where a limit ended that way and the next answer is older than that capture.
const refillsIn = (history: readonly Reading[]) =>
  history.flatMap((row, at) => {
    const next = history[at + 1];
    const own = row.routes.find(
      ({ account }) =>
        endedIn(row, account) &&
        next?.routes.some(
          (r) => r.account === account && endless(r) && r.observedAt < row.at
        ) === true
    );
    return own && next ? [{ at, next, own }] : [];
  });

test("The next answer can be older than the end that was evened out", () => {
  const { history } = readPool(reused);
  const refills = refillsIn(history);
  assert.ok(refills.length > 10, `${refills.length} such answers`);
  const steady = readPool({ ...reused, moved: () => 0 });
  const figures = comparable(figuresOf(history));
  assert.ok(figures.accounts > 0);
  assert.ok(figures.spare !== undefined);
  assert.deepEqual(figures, comparable(figuresOf(steady.history)));
});

test("An answer older than the one before still gives no figures", () => {
  const { history } = readPool(reused);
  const [refill] = refillsIn(history);
  assert.ok(refill);
  const { at, next, own } = refill;
  // Only its balances are older. With an old answer as well, the age alone
  // would close the week.
  const observedAt = own.observedAt - second;
  const older = recapture(
    next,
    next.routes.map((r) =>
      r.account === own.account
        ? { ...r, windows: r.windows.map((w) => ({ ...w, observedAt })) }
        : r
    ),
    new Map()
  );
  const { dial, plan } = figuresOf(history.with(at + 1, older));
  assert.equal(plan.stages[0]?.providers[0]?.required ?? 0, 0);
  const [row] = dial.providers;
  assert.ok(row && "reason" in row);
  assert.equal(row.reason, refusal.reset.reason);
});

const end = start + 5 * 60 * minute;
const answered = (
  observedAt: number,
  resetAt: number,
  changes: Partial<Route> = {}
): Route => {
  const row = route(observedAt, [4000, 1000]);
  return {
    ...row,
    windows: row.windows.map((w, i) => (i === 0 ? { ...w, resetAt } : w)),
    ...changes,
  };
};
const sessionIn = (row: Reading | undefined) => row?.routes[0]?.windows[0];
const balanceIn = (row: Reading | undefined) => {
  const { observedAt: _time, ...session } = sessionIn(row) ?? {};
  return session;
};

test("An answer that names the old period after its end counts for no new one", () => {
  const at = end + 300;
  // Asked before the end or just after it, the old balance is left behind. The
  // next answer can come from before the end too, but never a minute before it.
  for (const [observedAt, from] of [
    [end - 90 * second, end - minute],
    [end - 20 * second, end - 20 * second],
    [end + 100, end + 100],
  ] as const) {
    const session = sessionIn(sample(at, [answered(observedAt, end + 800)]));
    assert.equal(session?.resetAt, null);
    assert.equal(session.remaining, 10_000);
    assert.equal(session.observedAt, from);
  }
  // With a steady date the proxy refuses that answer. Its account is then
  // missing in the capture, and planning fills it in the same way.
  const before = sample(at - minute, [answered(end - 40 * second, end)]);
  const missing = sample(at, [
    {
      ...answered(at, end),
      healthy: false,
      unavailable: true,
      windows: [],
    },
  ]);
  const [, bridged] = bridgeReadings([before, missing]);
  const late = sample(at, [answered(end - 40 * second, end + 800)]);
  assert.deepEqual(balanceIn(bridged), balanceIn(late));
  // Until the end, the old period goes on, whichever side its date lies on.
  for (const by of [-700, 0, 800]) {
    const session = sessionIn(
      sample(end - 900, [answered(end - 20 * second, end + by)])
    );
    assert.equal(session?.resetAt, end);
    assert.equal(session.remaining, 6000);
  }
});

test("A date that moves by more is still another one", () => {
  const at = start + 60 * minute;
  for (const by of [-3 * 60 * minute, -minute, minute, 3 * 60 * minute]) {
    const session = sessionIn(sample(at, [answered(at, end + by + 700)]));
    assert.equal(session?.resetAt, end + by);
  }
});

test("A date away from a whole minute stays as it came", () => {
  const at = start + 60 * minute;
  for (const [by, kept] of [
    [5000, 0],
    [-5000, 0],
    [6000, 6000],
    [30_000, 30_000],
    [-40_000, -40_000],
  ] as const) {
    const session = sessionIn(sample(at, [answered(at, end + by)]));
    assert.equal(session?.resetAt, end + kept);
  }
});

test("Only Claude's subscription dates are evened out", () => {
  const at = start + 60 * minute;
  const [session] = answered(at, end + 700).windows;
  assert.ok(session);
  const { claudeWindow: _name, ...window } = session;
  const dates = (changes: Partial<Route>) =>
    sessionIn(
      sample(at, [answered(at, end + 700, { ...changes, windows: [window] })])
    )?.resetAt;
  assert.equal(dates({}), end);
  assert.equal(dates({ provider: "codex" }), end + 700);
  assert.equal(dates({ billing: "metered" }), end + 700);
});
