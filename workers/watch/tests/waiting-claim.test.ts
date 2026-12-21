// The proxy sidecar refreshes a credential ahead of expiry, and its claim
// waits while someone's request stays open on that account. What watch::status
// answers must not depend on how long that one request runs. This drives
// Watch's real collector, monitor and status read minute by minute over the
// same history with and without such a request, feeding it exactly what the
// sidecar answers meanwhile (examples/cliproxy/testdata/waiting-claim.json,
// which the sidecar's own test holds to its answers), and compares the whole
// watch::status answer, incidents included, byte for byte.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { createLogger } from "evlog";
import { EvlogLogger, testLayer } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { initialize as initializeLedger } from "ledger/ingest";
import type { Route } from "pool-routing";
import { afterAll, test } from "vitest";

import { initializeHistory } from "../src/aliases.ts";
import { capture } from "../src/collector.ts";
import { checkMinute, setup } from "../src/monitor.ts";
import { pageStatus } from "../src/page-status.ts";
import { readPageStatus } from "../src/queries.ts";
import type { StatusView } from "../src/report.ts";
import { settings } from "../src/settings.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const Answer = Schema.Struct({
  method: Schema.String,
  status: Schema.String,
  connected: Schema.Boolean,
  healthy: Schema.Boolean,
  windows: Schema.Boolean,
  observedAt: Schema.Literals(["the reading's own time", "none"]),
});
type Reply = typeof Answer.Type;
const fixture = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ waiting: Answer, refused: Answer }))
)(
  readFileSync(
    new URL(
      "../../../examples/cliproxy/testdata/waiting-claim.json",
      import.meta.url
    ),
    "utf-8"
  )
);
// What the sidecar answered before it kept a waiting slot's reading.
const unavailable: Reply = {
  method: "unavailable",
  status: "unavailable",
  connected: false,
  healthy: false,
  windows: false,
  observedAt: "none",
};

const minute = 60_000;
const quarter = 15 * minute;
const week = 7 * 24 * 60 * minute;
// The sidecar calls a reading fresh for 60 seconds and reports a slot whose
// reading is older as unknown_quota, never connected. A waiting slot's reading
// is fed here at the oldest age it can still be reported as connected.
const oldestShown = 59_999;
const start = Math.floor(Date.now() / quarter) * quarter - 8 * quarter;
const MINUTES = 72;

const directory = mkdtempSync(path.join(tmpdir(), "watch-waiting-claim-"));
const aliasFile = path.join(directory, "alias");
writeFileSync(
  aliasFile,
  Uint8Array.from({ length: 32 }, (_, i) => i + 7),
  { flag: "wx", mode: 0o600 }
);
process.env.POOL_NAME = "waiting-claim";
process.env.POOL_WATCH_ALIAS_FILE = aliasFile;

const template = await startPostgres();
await Effect.runPromise(
  Effect.gen(function* schema() {
    yield* createLeaseTable;
    yield* initializeHistory;
    yield* initializeLedger;
  }).pipe(Effect.provide(pgliteClient(template)))
);
afterAll(async () => {
  await template.close();
  rmSync(directory, { recursive: true, force: true });
});

// "solo" has one account, "pair" two. The refresh is on "only" and "second".
const slots = [
  { provider: "solo", account: "only" },
  { provider: "pair", account: "first" },
  { provider: "pair", account: "second" },
] as const;
const refreshing = new Set(["only", "second"]);

const route = (
  provider: string,
  account: string,
  at: number,
  answer?: Reply
): Route => {
  const observedAt =
    answer === undefined || answer.observedAt === "the reading's own time"
      ? at - (answer === fixture.waiting ? oldestShown : 0)
      : 0;
  return {
    provider,
    account,
    model: "base",
    aliases: [],
    restriction: null,
    connected: answer?.connected ?? true,
    healthy: answer?.healthy ?? true,
    observedAt,
    billing: "quota",
    maxStreams: 2,
    windows:
      answer === undefined || answer.windows
        ? [
            {
              bucket: `${account}-bucket`,
              kind: "quota",
              unit: "basis_points",
              limit: 10_000,
              remaining: 8000,
              shared: false,
              observedAt,
              cadence: "fixed",
              periodMs: week,
              resetAt: start + week,
            },
          ]
        : [],
  };
};

type Sample = "normal" | "waiting" | "refused";
type History = (m: number) => Sample;

// Record one regular sample a minute, run the monitor after it, and read
// watch::status after that, as the gateway would.
const run = async (history: History, waitingAnswer: Reply) => {
  const db = await template.clone();
  const answerFor = (kind: Sample) => {
    if (kind === "waiting") {
      return waitingAnswer;
    }
    return kind === "refused" ? fixture.refused : undefined;
  };
  try {
    return await record(db, history, answerFor);
  } finally {
    await db.close();
  }
};

const record = async (
  db: Awaited<ReturnType<typeof template.clone>>,
  history: History,
  answerFor: (kind: Sample) => Reply | undefined
) =>
  await Effect.runPromise(
    Effect.gen(function* drive() {
      const token = yield* acquire("waiting-claim", randomUUID(), 6_000_000);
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
      const clock = yield* TestClock.make();
      const timed = Effect.provideService(Clock.Clock, clock);
      const service = Layer.mergeAll(
        settings.of({ reserve: 0.2, failureRate: 0.05, retentionDays: 36 }),
        testLayer({})
      );
      const views: StatusView[] = [];
      for (let m = 0; m < MINUTES; m += 1) {
        const at = start + m * minute;
        const answer = answerFor(history(m));
        yield* clock.setTime(at);
        yield* capture(
          slots.map(({ provider, account }) =>
            route(
              provider,
              account,
              at,
              refreshing.has(account) ? answer : undefined
            )
          ),
          { streams: [], charges: [] },
          slots.map(({ provider, account }) => {
            const own = refreshing.has(account) ? answer : undefined;
            return {
              provider,
              account,
              method: own?.method ?? "loopback",
              status: own?.status ?? "connected",
            };
          }),
          "regular",
          undefined,
          at
        ).pipe(timed);
        yield* clock.setTime(at + 15_000);
        yield* checkMinute(config).pipe(
          privateSql,
          Effect.provideService(EvlogLogger, createLogger()),
          Effect.provide(service),
          timed
        );
        yield* clock.setTime(at + 30_000);
        views.push(pageStatus(yield* readPageStatus().pipe(timed)));
      }
      return views;
    }).pipe(Effect.scoped, Effect.provide(pgliteClient(db)))
  );

// Minute m's sample is at m minutes; quarter closes at m = 0, 15, 30, 45, 60.
// A claim at `claimAt` seconds that waits `drain` seconds covers the samples
// inside it. A refused claim leaves the slot not_rotated until the next claim,
// five minutes later; a claim the request no longer holds up commits at once.
const claims =
  (claimAt: number, drain: number, refusals: number): History =>
  (m) => {
    const s = m * 60;
    const backoff = 300;
    for (let k = 0; k <= refusals; k += 1) {
      const at = claimAt + k * (drain + backoff);
      const waits = k < refusals ? drain : 0;
      if (s > at && s < at + waits) {
        return "waiting";
      }
      if (k < refusals && s >= at + waits && s <= at + drain + backoff) {
        return "refused";
      }
    }
    return "normal";
  };
const scenarios: [string, History][] = [
  ["a 10 second request between two samples", claims(22 * 60 + 5, 10, 0)],
  [
    "a 30 second request across one sample",
    (m) => (m === 22 ? "waiting" : "normal"),
  ],
  [
    "a 90 second request, refused, across a quarter close",
    claims(44 * 60 + 40, 90, 1),
  ],
  ["a request that outlasts four refused claims", claims(44 * 60 + 40, 90, 4)],
];

const bytes = (views: readonly StatusView[]) =>
  views.map((view) => JSON.stringify(view));
const without = await run(() => "normal", fixture.waiting);

for (const [name, history] of scenarios) {
  test(`watch::status is byte-identical with and without ${name}`, async () => {
    const views = await run(history, fixture.waiting);
    assert.deepEqual(bytes(views), bytes(without));
  });
}

test("every scenario but the first reaches the slot, through a waiting claim or a refusal", () => {
  const reached = scenarios.map(([, history]) =>
    Array.from({ length: MINUTES }, (_, m) => history(m)).filter(
      (kind) => kind !== "normal"
    )
  );
  assert.deepEqual(
    reached.map((kinds) => [
      kinds.filter((kind) => kind === "waiting").length,
      kinds.filter((kind) => kind === "refused").length,
    ]),
    [
      [0, 0],
      [1, 0],
      [2, 5],
      [6, 20],
    ]
  );
});

test("watch::status still shows the sidecar's former answer, so the comparison can fail", async () => {
  const [, history] = scenarios[1] ?? [];
  assert.ok(history);
  const views = await run(history, unavailable);
  const before = bytes(without);
  const changed = bytes(views).flatMap((view, m) =>
    view === before[m] ? [] : [m]
  );
  assert.deepEqual(changed, [22, 23, 24]);
  assert.deepEqual(
    views[22]?.providers.map((p) => [p.provider, p.healthy]),
    [
      ["pair", 1],
      ["solo", 0],
    ]
  );
  assert.deepEqual(
    views[22]?.incidents.map((i) => [i.provider, i.kind]),
    [
      ["pair", "readings"],
      ["solo", "readings"],
    ]
  );
});

test("the comparison covers one and two accounts, the level and the incident list", () => {
  assert.deepEqual(
    without.at(-1)?.providers.map((p) => [p.provider, p.healthy, p.level]),
    [
      ["pair", 2, "tight"],
      ["solo", 1, "tight"],
    ]
  );
  assert.deepEqual(without.at(-1)?.incidents, []);
});
