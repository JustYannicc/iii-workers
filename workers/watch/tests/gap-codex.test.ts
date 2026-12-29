// Made-up ChatGPT pools with and without some of their minutes, by seed. FROM and
// COUNT name the seeds.
import assert from "node:assert/strict";

import { test } from "vitest";

import { gaugeView } from "../src/gauge-projection.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { bookedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const hour = 60 * minute;
const day = 24 * hour;
const quarter = 15 * minute;
const { COUNT = "2", FROM = "31901" } = process.env;

const random = (from: number) => {
  let state = from;
  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) % 2_147_483_648;
    return Math.abs(state) / 2_147_483_648;
  };
};

const lengths = { lost1: 1, lost2: 2, stop12: 12 };
type Kind = keyof typeof lengths;
const kinds = ["lost1", "lost2", "stop12"] as const;
const serves = (name: Kind) => name !== "stop12";

const poolOf = (seed: number) => {
  const draw = random(seed * 7907 + 1);
  draw();
  const pick = <T>(list: readonly T[]) =>
    list[Math.floor(draw() * list.length)] ?? list[0];
  const accounts = pick([2, 3, 4, 5, 7, 10]) ?? 3;
  const weekOnly = draw() < 0.5;
  // From many small requests to a few that take a large part of five hours.
  const real = pick([20, 40, 120, 400, 1500]) ?? 40;
  // So much of its week an account uses. A full pool could not show a dial that
  // is too bright.
  const load = 0.15 + 0.45 * draw();
  const busy = Math.min(2, (load * 17.8) / real);
  const pool: BookedPool = {
    accounts,
    ages: [0, pick([0, 26_000, 58_000, 71_000]) ?? 0],
    booked: pick([0, 40, 137, 300]) ?? 0,
    busy,
    joined: draw() < 0.4,
    provider: "codex",
    real,
    running: pick([0, 1, 2]) ?? 0,
    seed,
    weekEnds: Math.floor(draw() * 168) * hour,
    weeks: pick([2, 3]) ?? 2,
    ...(weekOnly && { weekOnly: true as const }),
  };
  const gaps = kinds.map((name, i) => {
    // One gap on each second day, always at another time of the day.
    const at = start + (1 + i * 2 + Math.floor(draw() * 2)) * day;
    const from = Math.floor(at + (6 + 14 * draw()) * hour);
    return { from, name, to: from + lengths[name] * minute };
  });
  return { gaps, pool, seen: draw };
};

const still = (
  pool: BookedPool,
  gaps: ReturnType<typeof poolOf>["gaps"]
): BookedPool => ({
  ...pool,
  load: (at) => {
    const stopped = gaps.some(
      (gap) => !serves(gap.name) && at + minute > gap.from && at < gap.to
    );
    if (stopped) {
      return 0;
    }
    const own = ((at - start) / hour) % 24;
    return own >= 8 && own < 18 ? pool.busy : pool.busy / 20;
  },
});

const read = (input: Evidence) => {
  const { request, verify } = prepareCapacity(input, [8, 8], false, true);
  const { stages } = projectCapacity(request, verify, "exhausted");
  const [dial] = gaugeView(prepareCapacity(input, [], true)).providers;
  assert.ok(dial);
  const rows = stages.flatMap(({ providers: [own] }) => (own ? [own] : []));
  return {
    dial:
      "sparePercent" in dial && dial.upperBound !== true
        ? dial.sparePercent
        : null,
    least: rows.map((row) => row.minimumAccounts ?? null),
    reason: rows[0]?.reason ?? null,
    required: rows.map((row) => row.required),
  };
};

for (let seed = Number(FROM); seed < Number(FROM) + Number(COUNT); seed += 1) {
  test(`seed ${seed}`, () => {
    const { gaps, pool } = poolOf(seed);
    const history = bookedPool(still(pool, gaps));
    const account = history.at(-1)?.routes[0]?.account ?? "";
    const twin = evidenceFor(history, 8, "codex", account);
    const text = (own: ReturnType<typeof read>) =>
      `${JSON.stringify(own.required)} least ${JSON.stringify(own.least)} dial ${own.dial} | ${own.reason}`;
    console.log(
      `POOL seed ${seed} | accounts ${pool.accounts} weekOnly ${pool.weekOnly === true} joined ${pool.joined} real ${pool.real} | ${text(read(twin))}`
    );
    for (const gap of gaps) {
      const first = history.findIndex((row) => row.at >= gap.from);
      const lost = {
        ...twin,
        counters: twin.counters.filter(
          ({ bucket }) =>
            serves(gap.name) || bucket + quarter <= gap.from || bucket > gap.to
        ),
        history: history.filter((row, i) =>
          serves(gap.name)
            ? i < first || i >= first + lengths[gap.name]
            : row.at <= gap.from || row.at >= gap.to
        ),
      };
      console.log(`GAP seed ${seed} | ${gap.name} | ${text(read(lost))}`);
    }
  });
}
