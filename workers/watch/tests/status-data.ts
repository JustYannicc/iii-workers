import type { Reading, RouteReading } from "../src/readings.ts";

const MINUTE = 60_000;
const quarter = 15 * MINUTE;
const now = 1_797_000_300_000;
const start = now - 8 * quarter;
const resetAt = now + 3 * 24 * 60 * MINUTE;

const route = (
  provider: string,
  account: string,
  at: number,
  used: number
): RouteReading => ({
  account,
  billing: "quota",
  connected: true,
  healthy: true,
  maxStreams: 4,
  model: "model-a",
  observedAt: at,
  provider,
  streams: 0,
  windows: [
    {
      bucket: `${account}-bucket-canary`,
      cadence: "fixed",
      kind: "quota",
      limit: 604,
      observedAt: at,
      periodMs: resetAt - start,
      remaining: 604 - used,
      reserved: 0,
      resetAt,
      shared: false,
      unit: "tokens",
    },
  ],
});

const accounts = { alpha: 4, beta: 2, gamma: 3 } as const;
const history: readonly Reading[] = Array.from({ length: 122 }, (_, index) => {
  const at = now - (120 - index) * MINUTE;
  return {
    at,
    regular: true,
    routes: Object.entries(accounts).flatMap(([provider, count]) =>
      Array.from({ length: count }, (__, n) =>
        route(
          provider,
          `${provider}-account-canary-${n}`,
          at,
          index + Math.max(0, index - 60)
        )
      )
    ),
  };
});

const incident = (kind: string, index: number) => ({
  kind,
  openedAt: now - (index + 2) * MINUTE,
  provider: "alpha",
  severity: "warning" as const,
  updatedAt: now - MINUTE,
});
const direct = ["readings", "heartbeat", "disconnected"];
const usage = ["failures", "budget", "reserve", "capacity", "quota", "future"];
const synthetic = {
  now: now + MINUTE,
  history,
  incidents: [...usage, ...direct].map(incident),
  readiness: { asOf: now, fresh: true, hours: [], lastCheckedAt: now },
};

export {
  MINUTE,
  quarter,
  now,
  start,
  resetAt,
  history,
  route,
  direct,
  synthetic,
};
