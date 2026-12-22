import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { initialize as ledger } from "ledger/ingest";

import { capture, initialize } from "../../src/collector.ts";
import { dispatchOne } from "../../src/dispatch.ts";
import { setup } from "../../src/monitor.ts";
import { healthFile, pool, tick, timed } from "./monitor-history.ts";

export const ageReceipts = Effect.gen(function* sixHoursSinceReceipt() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE watch_outbox SET sent_at=floor(extract(epoch FROM clock_timestamp())*1000)-21600000
    WHERE dedupe_key LIKE 'notice:renewal:%' AND status='sent'`;
});

export const day = 86_400_000;
export const monday = Date.parse("2035-01-08T09:00Z");
export const provider = "example";
const slot = { provider, account: "private-slot" };
const target = {
  channel: "CTEST",
  owner: "Operations",
  providers: [provider],
  functionId: "slack::chat::post-message" as const,
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/runbook",
};
const policy = {
  annualLimit: null,
  weekStartsOn: 1,
  zone: "UTC",
  otherMonthlyUsd: 0,
  prices: [],
};
export const held = {
  status: "unavailable",
  hold: { kind: "needs_reconciliation", occurrence: "a".repeat(64) },
} as const;

export const bootstrap = Effect.gen(function* prepareHistory() {
  yield* createLeaseTable;
  yield* initialize;
  yield* ledger;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
  yield* sql`CREATE TABLE access_enrollment(team text, at_ms bigint, enrolled integer)`;
  yield* sql`INSERT INTO access_enrollment VALUES ('private-team',0,1)`;
});

type Outcome = "sent" | "refused" | "lost";
export const connection = Effect.gen(function* connect() {
  const token = yield* acquire(pool, randomUUID(), 120_000);
  const config = { token, healthFile, delivery: target, policy };
  yield* setup(config);
  const messages: string[] = [];
  const attempts: string[] = [];
  let outcome: Outcome = "sent";
  const receiver = testLayer({
    name: "watch",
    intercept: ({ payload }) => {
      const post = Schema.decodeUnknownSync(
        Schema.Struct({ text: Schema.String })
      )(payload);
      attempts.push(post.text);
      if (outcome !== "refused") {
        messages.push(post.text);
      }
      if (outcome !== "sent") {
        return Effect.succeed({ ok: false });
      }
      return Effect.succeed({
        ok: true,
        channel: target.channel,
        ts: "1710000000.000001",
      });
    },
  });
  const send = (at: number, result: Outcome = "sent") => {
    outcome = result;
    return timed(
      at + 16_000,
      dispatchOne(token, target).pipe(Effect.provide(receiver))
    );
  };
  const sample = (
    at: number,
    state: { status: string } = held,
    count = 1,
    cadence: "regular" | "extra" | "paused" = "regular"
  ) =>
    Effect.gen(function* record() {
      const route = {
        ...slot,
        model: "private-model",
        aliases: [],
        maxStreams: 2,
        restriction: null,
        billing: "quota" as const,
        connected: true,
        healthy: true,
        observedAt: at,
        windows: [
          {
            observedAt: at,
            limit: 100,
            remaining: 99,
            resetAt: at + 3_600_000,
            shared: false,
            bucket: "private-balance",
            unit: "tokens" as const,
            kind: "quota" as const,
            periodMs: 3_600_000,
            cadence: "fixed" as const,
          },
        ],
      };
      const peers = Array.from({ length: count - 1 }, (_, index) => ({
        provider,
        account: `peer-${index}`,
      }));
      yield* timed(
        at,
        capture(
          [
            route,
            { ...route, model: "other-model" },
            ...peers.map((peer) => ({ ...route, ...peer })),
          ],
          { streams: [], charges: [] },
          [
            { ...slot, ...state, observedAt: at },
            ...peers.map((peer, index) => ({
              ...peer,
              ...held,
              observedAt: at,
              hold: {
                ...held.hold,
                occurrence: String(index).padStart(64, "0"),
              },
            })),
          ],
          cadence === "extra" ? "extra" : "regular"
        )
      );
      if (cadence !== "extra") {
        yield* tick(
          cadence === "paused" ? { ...config, delivery: null } : config,
          at + 15_000
        );
      }
    });
  return { sample, send, messages, attempts, token, config };
});
