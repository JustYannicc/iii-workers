// Any worker can read watch::sample's wide event through engine::logs::list,
// so it must not change with what one or two people did. Ledger's per-quarter
// operation counts are uncertified: one person's failed request in an
// otherwise idle quarter opens a failures incident. The incident stays in
// Watch's own tables for the operator; the scheduled run's event must read the
// same with or without that person.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Layer, Logger, References } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { createLogger } from "evlog";
import { EvlogLogger, testLayer } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { initialize as initializeLedger, record, seal } from "ledger/ingest";
import { afterAll, onTestFinished, test } from "vitest";

import { initializeHistory } from "../src/aliases.ts";
import { capture } from "../src/collector.ts";
import { checkMinute, setup } from "../src/monitor.ts";
import { settings } from "../src/settings.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const minute = 60_000;
const quarter = 15 * minute;
// Ledger refuses quarters older than 30 days by the database's clock, so the
// history sits a few hours back from now. Every tick is on Watch's own clock.
const start = Math.floor(Date.now() / quarter) * quarter - 16 * quarter;
const fire = (m: number) => start + m * minute + 15_000;
// The quarter [start, start + 15m) closes before minute 15's run.
const MINUTES = [13, 14, 15, 16, 17, 18];

const directory = mkdtempSync(path.join(tmpdir(), "watch-sample-event-"));
const aliasFile = path.join(directory, "alias");
writeFileSync(
  aliasFile,
  Uint8Array.from({ length: 32 }, (_, i) => i + 1),
  { flag: "wx", mode: 0o600 }
);
process.env.POOL_NAME = "sample-event";
process.env.POOL_WATCH_ALIAS_FILE = aliasFile;

const template = await startPostgres();
await Effect.runPromise(
  Effect.gen(function* schema() {
    const sql = yield* SqlClient.SqlClient;
    yield* createLeaseTable;
    yield* initializeHistory;
    yield* initializeLedger;
    yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
    yield* sql`CREATE TABLE access_enrollment(team TEXT NOT NULL, at_ms BIGINT NOT NULL, enrolled INTEGER NOT NULL)`;
    yield* sql`INSERT INTO access_enrollment VALUES ('amber', 0, 5)`;
  }).pipe(Effect.provide(pgliteClient(template)))
);
afterAll(async () => {
  await template.close();
  rmSync(directory, { recursive: true, force: true });
});

type Outcome = "ok" | "failed" | "denied" | "throttled";
interface Attempt {
  readonly who: string;
  readonly provider: "alpha" | "beta";
  readonly status: Outcome;
}
const models = { alpha: "model-a", beta: "model-b" } as const;

// Ledger's own record and seal, as Gateway's sealer writes a quarter. The
// certificate's witnesses (three people with tokens) never reach the counts
// the sampler reads; Watch reads them all the same.
const sealQuarter = (bucket: number, attempts: readonly Attempt[]) =>
  Effect.gen(function* sealOne() {
    for (const attempt of attempts) {
      const tokens = attempt.status === "ok" ? 120 : 0;
      yield* record({
        deliveryId: randomUUID(),
        turn: {
          team: "amber",
          provider: attempt.provider,
          model: models[attempt.provider],
          bucket,
          status: attempt.status,
          input: tokens,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          latencyMs: null,
          waitMs: null,
          generationMs: null,
          peakStreams: null,
          final: true,
          actualUsd: null,
        },
      });
    }
    const witnesses = new Set(
      attempts.flatMap((a) => (a.status === "ok" ? [a.who] : []))
    );
    yield* seal({
      bucket,
      witnessVersion: 1,
      poolSafe: witnesses.size >= 3,
      teams: witnesses.size >= 3 ? ["amber"] : [],
      segments: false,
      cells: [],
    });
  });

const routes = (at: number) =>
  (["alpha", "beta"] as const).flatMap((provider) =>
    ["slot-1", "slot-2"].map((account) => ({
      account,
      aliases: [],
      billing: "quota" as const,
      connected: true,
      healthy: true,
      maxStreams: 2,
      model: models[provider],
      observedAt: at,
      provider,
      restriction: null,
      windows: [],
    }))
  );
const capabilities = (["alpha", "beta"] as const).flatMap((provider) =>
  ["slot-1", "slot-2"].map((account) => ({
    account,
    provider,
    status: "connected",
  }))
);

// Runs the sampler minute by minute over one history, as the scheduled
// handler runs it (inside privateSql), and keeps everything each run said:
// its wide event and any Effect log line that left the boundary. privateSql
// turns Effect's tracer off for the run, so no span of its own leaves it.
const sample = async (attempts: readonly Attempt[]) => {
  const db = await template.clone();
  onTestFinished(async () => {
    await db.close();
  });
  return await Effect.runPromise(
    Effect.gen(function* run() {
      const sql = yield* SqlClient.SqlClient;
      const token = yield* acquire("sample-event", randomUUID(), 600_000);
      const config = {
        policy: {
          annualLimit: null,
          otherMonthlyUsd: 0,
          prices: [],
          weekStartsOn: 1,
          zone: "UTC",
        },
        token,
        delivery: null,
        healthFile: path.join(directory, `health-${randomUUID()}.json`),
      };
      yield* setup(config);
      yield* sealQuarter(start - quarter, []);
      yield* sealQuarter(start, attempts);
      const clock = yield* TestClock.make();
      const said: unknown[] = [];
      const lines = Logger.make(({ message }) => {
        said.push(message);
      });
      const service = Layer.mergeAll(
        settings.of({ reserve: 0.2, failureRate: 0.05, retentionDays: 36 }),
        testLayer({})
      );
      for (const m of MINUTES) {
        yield* clock.setTime(fire(m) - 10_000);
        yield* capture(
          routes(fire(m) - 10_000),
          { charges: [], streams: [] },
          capabilities
        ).pipe(Effect.provideService(Clock.Clock, clock));
        yield* clock.setTime(fire(m));
        const wide = createLogger();
        yield* checkMinute(config).pipe(
          privateSql,
          Effect.provideService(EvlogLogger, wide),
          Effect.provideService(References.CurrentLoggers, new Set([lines])),
          Effect.provide(service),
          Effect.provideService(Clock.Clock, clock)
        );
        said.push({ minute: m, event: wide.getContext() });
      }
      const incidents = yield* sql<{
        provider: string;
        kind: string;
      }>`SELECT provider, kind FROM watch_incidents WHERE state = 'open'`;
      return {
        said,
        incidents: incidents.map((i) => `${i.provider}/${i.kind}`),
      };
    }).pipe(Effect.scoped, Effect.provide(pgliteClient(db)))
  );
};

const ok = (who: string, provider: Attempt["provider"] = "alpha", n = 1) =>
  Array.from({ length: n }, (): Attempt => ({ who, provider, status: "ok" }));
const fails = (
  who: string,
  provider: Attempt["provider"] = "alpha",
  status: Outcome = "failed"
): Attempt => ({ who, provider, status });

// Each pair differs only in what one or two people did. The first history
// opens a failures incident for the operator; the second opens none.
const pairs: [string, readonly Attempt[], readonly Attempt[], string][] = [
  [
    "one person's failed request in an idle pool",
    [fails("ann")],
    [],
    "alpha/failures",
  ],
  [
    "one person's denied request",
    [fails("ann", "alpha", "denied")],
    [],
    "alpha/failures",
  ],
  [
    "one person's throttled request",
    [fails("ann", "alpha", "throttled")],
    [],
    "alpha/failures",
  ],
  [
    "two people's failed requests",
    [fails("ann"), fails("bea")],
    [...ok("ann"), ...ok("bea")],
    "alpha/failures",
  ],
  [
    "three people's failed requests",
    [fails("ann"), fails("bea"), fails("cal")],
    [...ok("ann"), ...ok("bea"), ...ok("cal")],
    "alpha/failures",
  ],
  [
    "one failure among three people's requests",
    [
      fails("ann"),
      ...ok("ann", "alpha", 2),
      ...ok("bea", "alpha", 3),
      ...ok("cal", "alpha", 3),
    ],
    [
      ...ok("ann", "alpha", 3),
      ...ok("bea", "alpha", 3),
      ...ok("cal", "alpha", 3),
    ],
    "alpha/failures",
  ],
  [
    "one person failing on another provider while four succeed",
    [
      fails("ann", "beta"),
      ...ok("bea", "alpha", 3),
      ...ok("cal", "alpha", 3),
      ...ok("dan", "alpha", 3),
      ...ok("eve", "alpha", 3),
    ],
    [
      ...ok("bea", "alpha", 3),
      ...ok("cal", "alpha", 3),
      ...ok("dan", "alpha", 3),
      ...ok("eve", "alpha", 3),
    ],
    "beta/failures",
  ],
];

for (const [name, withPerson, without, opened] of pairs) {
  test(`watch::sample says the same with and without ${name}`, async () => {
    const seen = await sample(withPerson);
    const control = await sample(without);
    // The operator still has the incident in Watch's own tables.
    assert.deepEqual(seen.incidents, [opened]);
    assert.deepEqual(control.incidents, []);
    assert.deepEqual(seen.said, control.said);
  });
}

test("watch::sample still says how many providers it saw and whether planning was available", async () => {
  const { said } = await sample([]);
  assert.deepEqual(said.at(-1), {
    minute: MINUTES.at(-1),
    event: { watch: { providers: 2, planningAvailable: true } },
  });
});
