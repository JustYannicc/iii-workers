import { randomUUID } from "node:crypto";

import { Effect, Redacted } from "effect";
import type { Route } from "pool-routing";

import type { Request } from "../src/routing/types.ts";

export const now = 1_800_000_000_000;
export const age = 60_000;
export const opus = "claude-opus-4-6";
export const sonnet = "claude-sonnet-4-6";
const columns = [
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_oauth_apps",
  "seven_day_cowork",
];
export const principal = {
  admin: false,
  team: "team",
  caller: "user",
  credential: "credential",
  maxConcurrent: 3,
  expiresAt: now + 10_000,
  entitlements: [],
};
export const options = {
  key: Redacted.make(randomUUID()),
  pool: "test",
  generation: 1,
  maxAgeMs: age,
  pinMs: 300_000,
  maxQueue: 2,
  maxWaitMs: 1000,
  check: Effect.void,
  inventory: Effect.succeed([]),
};
export const route = (
  model = sonnet,
  account = "a",
  zeros = [2],
  remaining = 9000
): Route => ({
  provider: "claude",
  account,
  model,
  billing: "quota",
  aliases: ["alias"],
  restriction: null,
  maxStreams: 2,
  healthy: true,
  connected: true,
  observedAt: now,
  windows: columns.map((name, i) => ({
    bucket: `${account}-${name}`,
    shared: false,
    limit: 10_000,
    kind: "quota",
    unit: "basis_points",
    remaining: zeros.includes(i) ? 0 : remaining,
    observedAt: now,
    resetAt: now + 3_600_000,
    periodMs: i === 0 ? 18_000_000 : 604_800_000,
    cadence: "fixed",
  })),
});
export const request: Request = {
  model: "alias",
  principal,
  verify: Effect.succeed(principal),
  sessionId: "conversation",
  estimate: { basis_points: 100 },
};
