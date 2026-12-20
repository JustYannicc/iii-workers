import { writeFileSync } from "node:fs";

import type { MeteredInventory } from "../src/metered-coverage.ts";
import type { Reading, WindowReading } from "../src/readings.ts";

const minute = 60_000;
const now = Date.UTC(2027, 0, 31, 23, 42);

// Declare the expected project independently of the observed counters.
const expected = (): MeteredInventory => ({
  complete: true,
  provider: "example",
  model: "model-a",
  aliases: ["slot-a"],
  windows: [
    {
      bucket: "short",
      kind: "rate",
      unit: "requests",
      shared: true,
      limit: 720,
      schedule: {
        cadence: "fixed",
        periodMs: 120 * minute,
        anchor: now + 8 * minute,
      },
    },
    {
      bucket: "long",
      kind: "rate",
      unit: "requests",
      shared: true,
      limit: 9000,
      schedule: {
        cadence: "fixed",
        periodMs: 1440 * minute,
        anchor: now + 14 * minute,
      },
    },
    {
      bucket: "spend",
      kind: "spend",
      unit: "micros",
      shared: true,
      limit: 150_000_000,
      schedule: { cadence: "calendar_month", timeZone: "UTC" },
    },
  ],
});

const sample = (age: number) => {
  const at = now - age * minute;
  const rate = {
    kind: "rate",
    unit: "requests",
    shared: true,
    cadence: "fixed",
    observedAt: at,
    remaining: 20 + 5 * age,
    reserved: age === 0 ? 5 : 0,
  } as const;
  return {
    at,
    routes: [
      {
        provider: "example",
        account: "slot-a",
        model: "model-a",
        billing: "metered",
        connected: true,
        healthy: true,
        streams: 0,
        maxStreams: 1,
        observedAt: at,
        windows: [
          {
            ...rate,
            bucket: "short",
            limit: 720,
            periodMs: 120 * minute,
            resetAt: now + 8 * minute,
          },
          {
            ...rate,
            bucket: "long",
            limit: 9000,
            periodMs: 1440 * minute,
            resetAt: now + 14 * minute,
          },
          {
            bucket: "spend",
            kind: "spend",
            unit: "micros",
            shared: true,
            limit: 150_000_000,
            cadence: "calendar_month",
            timeZone: "UTC",
            periodMs: 31 * 1440 * minute,
            resetAt: now + 18 * minute,
            observedAt: at,
            remaining: 160_000 + 40_000 * age,
            reserved: age === 0 ? 40_000 : 0,
          },
        ] satisfies WindowReading[],
      },
    ],
  } satisfies Reading;
};

export const meteredExample = () => ({
  schema: "watch-metered-v1",
  expected: expected(),
  readings: {
    provider: "example",
    now,
    history: Array.from({ length: 61 }, (_, index) => sample(60 - index)),
  },
});

if (import.meta.main) {
  try {
    writeFileSync(1, `${JSON.stringify(meteredExample())}\n`);
  } catch {
    process.exitCode = 2;
  }
}
