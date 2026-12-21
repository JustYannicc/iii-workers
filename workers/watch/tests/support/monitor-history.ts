// A pool's history up to the minute both open incidents could close: a saturated route opens
// capacity at minute -65, a stale counter opens readings at -64, and two healthy regular
// captures at -2 and -1 bring both to two healthy samples. The scheduled inventory is published
// through the real publisher before each check, so the head names every file Watch reads.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { createLogger } from "evlog";
import { EvlogLogger, testLayer } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  fenced,
  release,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { aliases, initializeHistory } from "../../src/aliases.ts";
import { capture } from "../../src/collector.ts";
import {
  bootstrapInventory,
  publishInventory,
} from "../../src/inventory-publisher.ts";
import type { Monitor } from "../../src/monitor.ts";
import { checkMinute, setup } from "../../src/monitor.ts";
import { parseWatchConfig } from "../../src/policy-config.ts";
import { monitorOptions, startupGeneration } from "../../src/runtime.ts";
import { settings } from "../../src/settings.ts";
import { meteredExample } from "../metered-example.ts";

const minute = 60_000;
export const pool = "fixture-scope";
export const provider = "example";
const account = "slot-a";
const {
  expected,
  readings: { now: origin },
} = meteredExample();
export const at = (i: number) => origin + i * minute;
export const fire = (i: number) => at(i) + 15_000;

const policy = {
  annualLimit: null,
  otherMonthlyUsd: 0,
  prices: [],
  weekStartsOn: 1,
  zone: "UTC",
};
const config = parseWatchConfig(
  JSON.stringify({ delivery: null, policy, meteredProviders: [provider] })
);
if (!config) {
  throw new Error("fixture configuration rejected");
}
const parsed = config;

// One private folder per test file: the alias key, the configuration's
// neighbour file and the heartbeat, as the runtime lays them out.
export const directory = mkdtempSync(path.join(tmpdir(), "watch-head-"));
export const configFile = path.join(directory, "watch.json");
export const side = `${configFile}.metered`;
export const healthFile = path.join(directory, "health.json");
const aliasFile = path.join(directory, "alias");
writeFileSync(
  aliasFile,
  Uint8Array.from({ length: 32 }, (_, i) => i),
  { flag: "wx", mode: 0o600 }
);
process.env.POOL_NAME = pool;
process.env.POOL_WATCH_ALIAS_FILE = aliasFile;

const window = (
  bucket: string,
  limit: number,
  remaining: number,
  periodMs: number,
  resetAt: number
) => ({ bucket, limit, remaining, periodMs, resetAt, shared: true });

const routeAt = (i: number) => {
  const observedAt = at(i);
  const rate = { kind: "rate", unit: "requests", cadence: "fixed" } as const;
  return {
    provider,
    account,
    aliases: [],
    model: "model-a",
    billing: "metered" as const,
    quotaScope: "synthetic",
    restriction: null,
    healthy: true,
    connected: true,
    observedAt,
    maxStreams: 1,
    windows: [
      {
        ...window("short", 720, 220 - 2 * i, 240 * minute, at(8)),
        ...rate,
        observedAt: observedAt - (i === -64 ? 120_000 : 0),
      },
      {
        ...window("long", 9000, 5000 - 2 * i, 1440 * minute, at(14)),
        ...rate,
        observedAt,
      },
      {
        ...window(
          "spend",
          150_000_000,
          30_000_000 - 1000 * i,
          31 * 1440 * minute,
          at(18)
        ),
        kind: "spend",
        unit: "micros",
        cadence: "calendar_month",
        timeZone: "UTC",
        observedAt,
      },
    ],
  } as const;
};

export const clock = Effect.runSync(Effect.scoped(TestClock.make()));
export const timed = <A, E, R>(time: number, effect: Effect.Effect<A, E, R>) =>
  clock
    .setTime(time)
    .pipe(
      Effect.andThen(effect.pipe(Effect.provideService(Clock.Clock, clock)))
    );

// Snapshots as the producer writes them: the declared project under its
// aliases, a two-minute lifetime and the whole history in range.
export const snapshots = Effect.gen(function* declare() {
  const names = yield* aliases;
  const declaration = {
    ...expected,
    aliases: [names.account(provider, account)],
    windows: expected.windows.map((w) => ({
      ...w,
      bucket: names.bucket(provider, w.bucket),
      schedule:
        w.bucket === "short"
          ? { ...w.schedule, periodMs: 240 * minute }
          : w.schedule,
    })),
  };
  const replacement = {
    ...declaration,
    aliases: [names.account(provider, "slot-b")],
  };
  const snapshot = (
    issuedAt: number,
    declarations: readonly unknown[] = [declaration]
  ) =>
    Buffer.from(
      JSON.stringify({
        schema: "watch-inventory-v1",
        pool,
        issuedAt,
        expiresAt: issuedAt + 120_000,
        effectiveFrom: at(-150),
        effectiveUntil: at(3200),
        declarations,
      })
    );
  return { snapshot, replacement };
});

export const publish = (time: number, bytes: Buffer, revision = time) =>
  timed(
    time,
    publishInventory({ pool, providers: [provider] }, configFile, {
      revision,
      bytes,
    })
  );

export const task = (token: Generation): Monitor => ({
  token,
  healthFile,
  ...monitorOptions(parsed, pool, configFile, [healthFile]),
});

export const services = Layer.mergeAll(
  settings.of({ reserve: 0.2, failureRate: 0.05, retentionDays: 36 }),
  testLayer({ name: "watch" })
);

export const tick = (monitor: Monitor, time: number, log = createLogger()) =>
  timed(
    time,
    checkMinute(monitor).pipe(
      privateSql,
      Effect.provideService(EvlogLogger, log),
      Effect.provide(services)
    )
  );

export const captureMinute = (token: Generation, i: number) =>
  timed(
    at(i),
    fenced(
      token,
      capture(
        [routeAt(i)],
        {
          charges: [],
          streams:
            i === -65 ? [{ provider, account, count: 1, retryAt: 0 }] : [],
        },
        [{ account, provider, status: "connected" }],
        "regular"
      )
    )
  );

// Ends with minute 0 captured and published, before its check runs.
export const seedHistory = Effect.gen(function* history() {
  yield* createLeaseTable;
  yield* initializeHistory;
  const owner = "seed";
  yield* acquire(pool, owner, 120_000);
  const token = yield* startupGeneration(pool, owner);
  const monitor = task(token);
  yield* setup(monitor);
  yield* bootstrapInventory(pool);
  const { snapshot } = yield* snapshots;
  for (let i = -125; i <= -65; i += 1) {
    yield* captureMinute(token, i);
  }
  yield* publish(fire(-65) - 1, snapshot(fire(-65) - 1));
  yield* tick(monitor, fire(-65));
  yield* captureMinute(token, -64);
  yield* publish(fire(-64) - 1, snapshot(fire(-64) - 1));
  yield* tick(monitor, fire(-64));
  for (let i = -63; i <= -2; i += 1) {
    yield* captureMinute(token, i);
  }
  yield* publish(fire(-2) - 1, snapshot(fire(-2) - 1));
  yield* tick(monitor, fire(-2));
  yield* captureMinute(token, -1);
  yield* publish(fire(-1) - 1, snapshot(fire(-1) - 1));
  yield* tick(monitor, fire(-1));
  yield* captureMinute(token, 0);
  yield* publish(fire(0) - 1000, snapshot(fire(0) - 1000));
  yield* release(token);
});
