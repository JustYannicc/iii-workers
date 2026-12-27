// Small made-up Codex pools, minute by minute or from the recorder, and the dial
// that the plan gives them.
import assert from "node:assert/strict";

import { inventory } from "../src/claude-inventory.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import type { Reading } from "../src/readings.ts";
import type { BookedPool } from "./booked-pools.ts";
import { route } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

export const people = 5;

export const codex = (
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

export const framesOf = (history: readonly Reading[]) => {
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

export const dialOf = (history: readonly Reading[]) => {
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

export const pool = {
  accounts: 2,
  ages: [0, 71_000],
  booked: 0,
  busy: 0.25,
  joined: true,
  provider: "codex",
  real: 20,
  weeks: 2,
} as const satisfies BookedPool;

export const moving: BookedPool = {
  accounts: 2,
  ages: [0, 71_000],
  booked: 0,
  busy: 0.25,
  joined: false,
  provider: "codex",
  real: 20,
  weeks: 2,
};
