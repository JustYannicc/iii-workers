import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { acquire, check } from "iii-effect-adapters/generation";
import type { Route } from "pool-routing";

import { makeRouter } from "../src/routing/router.ts";
import type { Principal } from "../src/routing/router.ts";
import { openOutbox } from "../src/team/outbox.ts";

const port = Number(process.env.OUTBOX_TEST_PORT);
const password = process.env.OUTBOX_TEST_PASSWORD;
assert.ok(
  Number.isInteger(port) &&
    port > 1024 &&
    port !== 5432 &&
    port <= 65_535 &&
    password !== undefined &&
    password.length > 0
);

export const connection = {
  host: "127.0.0.1",
  database: "postgres",
  username: "postgres",
  password: Redacted.make(password),
  port,
};
export const pg = () => PgClient.layer(connection);
export const pool = "example";
export const principal: Principal = {
  caller: "caller",
  credential: "example",
  team: "team",
  admin: false,
  maxConcurrent: 4,
  expiresAt: Date.now() + 600_000,
  entitlements: [],
};
export const request = {
  principal,
  verify: Effect.succeed(principal),
  model: "tiny",
  provider: "lab",
  estimate: { requests: 4 },
};

// Take a fresh reading per lease and allow for slight database clock skew.
const inventory = (observedAt: number) =>
  ["one", "two"].map((account): Route => ({
    provider: request.provider,
    model: request.model,
    account,
    aliases: [],
    restriction: null,
    connected: true,
    healthy: true,
    observedAt,
    maxStreams: 4,
    billing: "quota",
    windows: [
      {
        bucket: account,
        unit: "requests",
        kind: "quota",
        shared: false,
        observedAt,
        resetAt: observedAt + 590_000,
        periodMs: 600_000,
        limit: 100,
        remaining: 100,
      },
    ],
  }));

export const open = (key: string) =>
  Effect.gen(function* openWriter() {
    const token = yield* acquire(pool, randomUUID(), 60_000);
    const router = makeRouter({
      pool,
      generation: token.generation,
      check: check(token),
      key: Redacted.make(key),
      inventory: Effect.succeed(inventory(Date.now() - 500)),
      maxQueue: 4,
      maxWaitMs: 5000,
      pinMs: 60_000,
      maxAgeMs: 120_000,
    });
    yield* router.initialize;
    yield* router.recover;
    const writer = yield* openOutbox(token);
    return { token, router, writer };
  });
