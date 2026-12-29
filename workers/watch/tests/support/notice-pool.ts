// A pool of one account, of Codex unless a test says otherwise, with a peer
// beside it where a test wants one, whose Watch sends its notices to a receiver
// that keeps their texts.
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { initialize as ledger } from "ledger/ingest";
import { afterAll, onTestFinished } from "vitest";

import { capture, initialize } from "../../src/collector.ts";
import { dispatchOne } from "../../src/dispatch.ts";
import { setup } from "../../src/monitor.ts";
import type { Monitor } from "../../src/monitor.ts";
import { directory, healthFile, pool, tick, timed } from "./monitor-history.ts";
import { pgliteClient, startPostgres } from "./pglite.ts";

const db = await startPostgres();
afterAll(async () => {
  await db.close();
  rmSync(directory, { recursive: true, force: true });
});
export const provider = "codex";
const target = {
  channel: "CTEST",
  owner: "Operations",
  providers: [provider],
  functionId: "slack::chat::post-message" as const,
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/runbook",
};
export const first = "a".repeat(64);
export const second = "b".repeat(64);
// Keep the twelve-hour check away from Monday's digest boundary and
// exercise reminder deadlines beyond the database receipt clock.
export const start = Date.parse("2035-01-03T12:00Z");
export const time = (i: number) => start + i * 60_000;
export const slot = { provider, account: "private-slot" };
export const route = (observedAt: number) => ({
  ...slot,
  model: "model",
  aliases: [],
  maxStreams: 2,
  restriction: null,
  billing: "quota" as const,
  connected: true,
  healthy: true,
  observedAt,
  windows: [
    {
      observedAt,
      limit: 100,
      remaining: 99,
      resetAt: observedAt + 3_600_000,
      shared: false,
      bucket: "balance",
      unit: "tokens" as const,
      kind: "quota" as const,
      periodMs: 3_600_000,
      cadence: "fixed" as const,
    },
  ],
});
export const held = (occurrence: string) => ({
  status: "unavailable",
  hold: { kind: "needs_reconciliation" as const, occurrence },
});
export const unknown = {
  status: "unavailable",
  unavailableReason: "writer_unconfirmed" as const,
};

export const fixture = async (served = provider) => {
  const delivery = { ...target, providers: [served] };
  const copy = await db.clone();
  onTestFinished(async () => {
    await copy.close();
  });
  const messages: string[] = [];
  const receiver = testLayer({
    name: "watch",
    intercept: ({ payload }) => {
      const post = Schema.decodeUnknownSync(
        Schema.Struct({ text: Schema.String })
      )(payload);
      if (!post.text.includes("Service checks for week")) {
        messages.push(post.text);
      }
      return Effect.succeed({
        ok: true,
        channel: target.channel,
        ts: "1710000000.000001",
      });
    },
  });
  const connect = Effect.gen(function* connect() {
    const token = yield* acquire(pool, randomUUID(), 60_000);
    // A test can set delivery up later.
    const config: Omit<Monitor, "delivery"> & {
      delivery: Monitor["delivery"];
    } = {
      token,
      healthFile,
      delivery,
      policy: {
        annualLimit: null,
        weekStartsOn: 1,
        zone: "UTC",
        otherMonthlyUsd: 0,
        prices: [],
      },
    };
    yield* setup(config);
    // Without a state the account is no longer in the inventory.
    const sample = (
      i: number,
      state: { status: string } | null,
      pair:
        | boolean
        | { status: string; provider?: string; remaining?: number } = false
    ) =>
      Effect.gen(function* recordSample() {
        const at = time(i);
        const r = { ...route(at), provider: served };
        const {
          status,
          remaining = 99,
          ...named
        } = pair === true || pair === false ? { status: "unavailable" } : pair;
        const peer = { account: "peer", provider: served, ...named };
        const routes = [
          ...(state ? [r, { ...r, model: "other" }] : []),
          ...(pair === false
            ? []
            : [
                {
                  ...r,
                  ...peer,
                  windows: r.windows.map((w) => ({
                    ...w,
                    bucket: "peer-balance",
                    remaining,
                  })),
                },
              ]),
        ];
        const capabilities = [
          ...(state
            ? [{ ...slot, provider: served, ...state, observedAt: at }]
            : []),
          ...(pair === false
            ? []
            : [
                {
                  ...peer,
                  ...(pair === true ? held(second) : { status }),
                  observedAt: at,
                },
              ]),
        ];
        yield* timed(
          at,
          capture(routes, { charges: [], streams: [] }, capabilities, "regular")
        );
        yield* tick(config, at + 15_000);
      });
    const send = dispatchOne(token, delivery).pipe(Effect.provide(receiver));
    return { sample, send, token, config };
  });
  const client = pgliteClient(copy);
  await Effect.runPromise(
    Effect.gen(function* bootstrap() {
      yield* createLeaseTable;
      yield* initialize;
      yield* ledger;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
      yield* sql`CREATE TABLE access_enrollment(team text, at_ms bigint, enrolled integer)`;
      yield* sql`INSERT INTO access_enrollment VALUES ('team',0,1)`;
    }).pipe(Effect.provide(client))
  );
  return { client, connect, messages };
};

export const health = async () =>
  Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ healthy: Schema.Boolean }))
  )(await readFile(healthFile, "utf-8"));
