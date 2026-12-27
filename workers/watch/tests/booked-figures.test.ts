// The forecast and the dial of pools whose requests are booked.
import assert from "node:assert/strict";

import { test } from "vitest";

import { gaugeView } from "../src/gauge-projection.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { bookedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const hour = 60 * minute;

const forecastOf = (evidence: Evidence) => {
  const { request, verify } = prepareCapacity(evidence, [], false, true);
  const [stage] = projectCapacity(request, verify, "exhausted").stages;
  const [row] = stage?.providers ?? [];
  assert.equal(row?.quality, "ready", row?.reason ?? "no forecast");
  assert.ok(row.required !== null);
  return row.required;
};
const dialOf = (evidence: Evidence) => {
  const [row] = gaugeView(prepareCapacity(evidence, [], true)).providers;
  assert.ok(row && "sparePercent" in row, JSON.stringify(row));
  return row.sparePercent;
};

type Pool = Omit<BookedPool, "booked" | "weeks">;
const pools = {
  "4 busy Claude accounts with three models": {
    accounts: 4,
    busy: 4,
    models: 3,
    provider: "claude",
    real: 5,
  },
  "4 Claude accounts": {
    accounts: 4,
    busy: 0.25,
    provider: "claude",
    real: 20,
  },
  "4 Codex accounts": { accounts: 4, busy: 0.25, provider: "codex", real: 20 },
  "8 Codex accounts": { accounts: 8, busy: 0.5, provider: "codex", real: 40 },
} as const satisfies Record<string, Pool>;

const evidenceOf = (name: keyof typeof pools, booked: number) => {
  const pool = pools[name];
  const history = bookedPool({
    ...pool,
    booked,
    running: 2,
    ...(booked > 0 && { untilLearned: 100 }),
    weekEnds: 11 * hour + 2000,
    weeks: 2,
    ...(pool.provider === "codex" && { weekOnly: true as const }),
  });
  return evidenceFor(history, pool.accounts, pool.provider, "slot-0");
};

// A booking near the real use, and the most that a request books.
test.each([
  ["4 Claude accounts", 30],
  ["4 Claude accounts", 100],
  ["4 busy Claude accounts with three models", 15],
  ["4 Codex accounts", 30],
  ["4 Codex accounts", 100],
  ["8 Codex accounts", 50],
] as const)(
  "%s that book %i a request get the figures of the provider’s readings",
  (name, booked) => {
    const [alone, own] = [evidenceOf(name, 0), evidenceOf(name, booked)];
    const [required, accounts] = [forecastOf(alone), forecastOf(own)];
    assert.ok(accounts >= required, `${accounts} for ${required}`);
    assert.ok(accounts <= required + 1, `${accounts} for ${required}`);
    const [spare, left] = [dialOf(alone), dialOf(own)];
    assert.ok(left <= spare && left >= spare - 3, `${left} for ${spare}`);
  }
);
