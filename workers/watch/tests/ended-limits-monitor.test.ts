// The real monitor meets a capture whose balance is missing because a limit ended.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  createLeaseTable,
  fenced,
} from "iii-effect-adapters/generation";
import { initialize as initializeLedger } from "ledger/ingest";
import type { Route } from "pool-routing";
import { afterAll, test } from "vitest";

import { initializeHistory } from "../src/aliases.ts";
import { capture } from "../src/collector.ts";
import { setup } from "../src/monitor.ts";
import {
  at,
  directory,
  fire,
  healthFile,
  pool,
  task,
  tick,
  timed,
} from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const db = await startPostgres();
afterAll(async () => {
  await db.close();
  rmSync(directory, { recursive: true, force: true });
});

const minute = 60_000;
const week = 10_080 * minute;
// The five hours of the first account end ten seconds before this capture.
const ended = 6;
const resetAt = at(ended) - 10_000;

const routeOf = (account: string, i: number): Route => {
  const observedAt = at(i) - 30_000;
  const common = {
    cadence: "fixed",
    kind: "quota",
    limit: 10_000,
    observedAt,
    remaining: 9000,
    shared: false,
    unit: "basis_points",
  } as const;
  const later = at(200);
  const session = account === "one" && i <= ended ? resetAt : later;
  return {
    account,
    aliases: [],
    billing: "quota",
    connected: true,
    healthy: true,
    maxStreams: 2,
    model: "gpt-5",
    observedAt,
    provider: "codex",
    restriction: null,
    windows: [
      {
        ...common,
        bucket: `${account}-primary`,
        periodMs: 300 * minute,
        resetAt: session,
      },
      {
        ...common,
        bucket: `${account}-secondary`,
        periodMs: week,
        resetAt: later,
      },
    ],
  };
};

const readHealth = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ healthy: Schema.Boolean }))
);

test("an open readings alarm waits for the next answer, and the health file stays well", async () => {
  const seen: (readonly [readonly number[], boolean])[] = [];
  await Effect.runPromise(
    Effect.gen(function* watchMinutes() {
      yield* createLeaseTable;
      yield* initializeHistory;
      yield* initializeLedger;
      const token = yield* acquire(pool, randomUUID(), 120_000);
      const monitor = { ...task(token), inventory: undefined };
      yield* setup(monitor);
      const sql = yield* SqlClient.SqlClient;
      for (let i = 0; i <= 7; i += 1) {
        const routes = [routeOf("one", i), routeOf("two", i)];
        // The second account can't be read in minutes 2 and 3.
        const failing = i === 2 || i === 3;
        yield* timed(
          at(i),
          fenced(
            token,
            capture(
              routes,
              { charges: [], streams: [] },
              routes.map(({ account, observedAt, provider }) => ({
                account,
                observedAt,
                provider,
                status:
                  failing && account === "two" ? "unknown_quota" : "connected",
              })),
              "regular",
              undefined,
              at(i) - 30_000,
              (route, time) =>
                route.windows.every(
                  (w) => w.resetAt === null || w.resetAt > time
                )
            )
          )
        );
        yield* tick(monitor, fire(i));
        const open = yield* sql<{
          healthy_samples: number;
        }>`SELECT healthy_samples FROM watch_incidents
          WHERE provider='codex' AND kind='readings' AND state='open'`;
        const { healthy } = readHealth(readFileSync(healthFile, "utf-8"));
        seen.push([open.map((row) => row.healthy_samples), healthy]);
      }
    }).pipe(Effect.provide(pgliteClient(db)))
  );
  assert.deepEqual(seen, [
    [[], true],
    [[], true],
    [[0], false],
    [[0], false],
    [[1], true],
    [[2], true],
    [[2], true],
    [[], true],
  ]);
});
