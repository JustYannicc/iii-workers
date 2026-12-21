import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Clock, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { createLogger } from "evlog";
import { EvlogLogger, testLayer } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  fenced,
  release,
} from "iii-effect-adapters/generation";

import { capture, initialize } from "../src/collector.ts";
import {
  deliveryFailed,
  deliveryService,
  dispatchOne,
} from "../src/dispatch.ts";
import { checkMinute, setup } from "../src/monitor.ts";
import type { Target } from "../src/notice.ts";
import { enqueueDigest } from "../src/outbox.ts";
import { settings } from "../src/settings.ts";

const minute = 60_000;
const start = Date.parse("2026-01-05T08:00Z");
const provider = "example";
const account = "slot-a";
const target: Target = {
  channel: "C01234567",
  functionId: "slack::chat::post-message",
  owner: "Operations",
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/check",
  providers: [provider],
};
const policy = {
  weekStartsOn: 1,
  zone: "UTC",
  annualLimit: null,
  otherMonthlyUsd: 0,
  prices: [],
};
const readPost = Schema.decodeUnknownSync(
  Schema.Struct({
    channel: Schema.String,
    text: Schema.String,
    thread_ts: Schema.optionalKey(Schema.String),
  }),
  { onExcessProperty: "error" }
);

// Run against an empty disposable PostgreSQL database with synthetic input.
export const notificationDrill = (directory: string) =>
  Effect.scoped(
    Effect.gen(function* drill() {
      const sql = yield* SqlClient.SqlClient;
      const pool = randomUUID();
      const healthFile = path.join(directory, "health");
      const key = path.join(directory, "key");
      const roster = path.join(directory, "roster");
      const original = { ...process.env };
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const name of [
            "POOL_NAME",
            "POOL_WATCH_ALIAS_FILE",
            "POOL_WATCH_ROSTER_FILE",
          ]) {
            const value = original[name];
            if (value === undefined) {
              Reflect.deleteProperty(process.env, name);
            } else {
              process.env[name] = value;
            }
          }
        })
      );
      writeFileSync(key, randomBytes(32), { mode: 0o600, flag: "wx" });
      writeFileSync(roster, JSON.stringify([account]), {
        mode: 0o600,
        flag: "wx",
      });
      process.env.POOL_NAME = pool;
      process.env.POOL_WATCH_ALIAS_FILE = key;
      process.env.POOL_WATCH_ROSTER_FILE = roster;
      yield* createLeaseTable;
      yield* initialize;
      let token = yield* acquire(pool, "first", 120_000);
      const config = () => ({ delivery: target, token, policy, healthFile });
      yield* setup({ ...config(), delivery: null });
      yield* enqueueDigest({ at: start, key: "old", text: "private-marker" });
      yield* setup(config());
      yield* Effect.flip(
        setup({ ...config(), delivery: { ...target, channel: "COTHER" } })
      );
      const clock = yield* TestClock.make();
      const timed = Effect.provideService(Clock.Clock, clock);
      const calls: ReturnType<typeof readPost>[] = [];
      const events: unknown[] = [];
      let loseReply = true;
      const service = Layer.mergeAll(
        settings.of({ reserve: 0.2, failureRate: 0.05, retentionDays: 36 }),
        testLayer({
          name: "watch",
          onEvent: (event) => {
            events.push(event);
          },
          intercept: ({ payload }) => {
            const post = readPost(payload);
            calls.push(post);
            if (loseReply) {
              loseReply = false;
              return Effect.succeed({ ok: false });
            }
            return Effect.succeed({
              ok: true,
              channel: target.channel,
              ts: "1710000000.000001",
            });
          },
        })
      );
      const sample = (
        index: number,
        mode: "normal" | "busy" | "disconnected" = "normal"
      ) =>
        Effect.gen(function* record() {
          const at = start + index * minute;
          yield* clock.setTime(at);
          const connected = mode !== "disconnected";
          yield* fenced(
            token,
            capture(
              [
                {
                  provider,
                  account,
                  model: "private-marker",
                  restriction: null,
                  billing: "quota",
                  connected,
                  healthy: connected,
                  observedAt: at,
                  maxStreams: 1,
                  aliases: [],
                  windows: [
                    {
                      bucket: "weekly",
                      kind: "quota",
                      unit: "tokens",
                      limit: 10_000,
                      remaining: 100 - index,
                      periodMs: 7 * 1440 * minute,
                      resetAt: start + 1440 * minute,
                      cadence: "fixed",
                      observedAt: at,
                      shared: false,
                    },
                  ],
                },
              ],
              {
                charges: [],
                streams:
                  mode === "busy"
                    ? [{ provider, account, count: 1, retryAt: 0 }]
                    : [],
              },
              [
                {
                  provider,
                  account,
                  status: connected ? "connected" : "disconnected",
                },
              ],
              "regular"
            )
          ).pipe(timed);
        });
      const tick = (index: number) =>
        Effect.gen(function* check() {
          yield* clock.setTime(start + index * minute + 15_000);
          yield* checkMinute(config()).pipe(
            timed,
            Effect.provideService(EvlogLogger, createLogger()),
            Effect.provide(service)
          );
        });
      const send = () =>
        dispatchOne(token, target).pipe(Effect.provide(service));
      for (let i = 0; i <= 60; i += 1) {
        yield* sample(i);
      }
      yield* tick(60);
      yield* tick(60);
      assert.equal(yield* deliveryFailed, false);
      yield* send();
      assert.equal(calls.length, 1);
      assert.match(
        calls[0]?.text ?? "",
        /week starting 2025-12-29.*\nexample: .*coverage unknown/u
      );
      assert.equal(yield* deliveryFailed, true);
      const [delay] =
        yield* sql`SELECT available_at-failed_at AS delay FROM watch_outbox WHERE failed_at IS NOT NULL`;
      assert.equal(delay?.delay, 30_000);
      yield* send();
      assert.equal(calls.length, 1);
      yield* tick(60);
      assert.match(readFileSync(healthFile, "utf-8"), /"deliveryFailed":true/u);
      const old = token;
      yield* release(token);
      token = yield* acquire(pool, "replacement", 120_000);
      yield* setup(config());
      yield* sql`UPDATE watch_outbox SET available_at=0 WHERE failed_at IS NOT NULL`;
      yield* Effect.flip(
        dispatchOne(old, target).pipe(Effect.provide(service))
      );
      yield* send();
      assert.deepEqual(calls[1], calls[0]);
      assert.equal(yield* deliveryFailed, false);
      yield* sample(61);
      yield* tick(61);
      // Old sample times must not age a notice before it enters the queue.
      assert.equal(yield* deliveryFailed, false);
      yield* sql`UPDATE watch_outbox SET available_at=available_at-30000
        WHERE kind='incident' AND status='pending'`;
      assert.equal(yield* deliveryFailed, true);
      yield* send();
      assert.match(calls.at(-1)?.text ?? "", /capacity: low/u);
      yield* sample(62, "busy");
      yield* tick(62);
      yield* send();
      assert.match(calls.at(-1)?.text ?? "", /exhausted or near exhaustion/u);
      assert.equal(calls.at(-1)?.thread_ts, "1710000000.000001");
      yield* sample(63, "busy");
      yield* tick(63);
      yield* send();
      assert.equal(calls.length, 4);
      yield* sample(64, "disconnected");
      yield* tick(64);
      yield* send();
      assert.match(calls.at(-1)?.text ?? "", /Slot slot-a disconnected/u);
      const receiptTime = sql`SELECT last_notified_at FROM watch_incidents WHERE kind='disconnected'`;
      const confirmed = yield* receiptTime;
      yield* tick(66);
      yield* send();
      yield* send();
      assert.ok(calls.some((c) => c.text.includes("No current inventory")));
      assert.ok(calls.some((c) => c.text.includes("Readings stale")));
      for (const i of [67, 68, 69]) {
        yield* sample(i);
        yield* tick(i);
        yield* tick(i);
        if (i < 69) {
          assert.deepEqual(yield* receiptTime, confirmed);
          yield* send();
          assert.equal(calls.length, 7);
        }
      }
      for (let i = 0; i < 4; i += 1) {
        yield* send();
      }
      assert.equal(calls.filter((c) => c.text.includes("RECOVERED")).length, 3);
      assert.equal(calls.filter((c) => c.text.includes(account)).length, 1);
      assert.equal(calls.length, 10);
      assert.equal(
        (yield* sql`SELECT 1 FROM watch_outbox WHERE dedupe_key LIKE 'notice:%' AND status <> 'sent'`)
          .length,
        0
      );
      assert.deepEqual(
        yield* sql`SELECT attempts FROM watch_outbox WHERE dedupe_key='digest:old'`,
        [{ attempts: 0 }]
      );
      assert.doesNotMatch(
        JSON.stringify(calls),
        /private-marker|[a-f0-9]{64}/u
      );
      assert.doesNotMatch(
        JSON.stringify(events) + readFileSync(healthFile, "utf-8"),
        /slot-a|private-marker/u
      );
      // Hold the first receiver call open while the initial health file lands.
      yield* tick(71);
      const startup = path.join(directory, "startup");
      const sender = deliveryService(token, target, startup);
      sender.observe({ checkedAt: start + 71 * minute, healthy: false });
      let receiving = false;
      const receiver = testLayer({
        name: "watch",
        intercept: () => {
          receiving = true;
          return Effect.never;
        },
      });
      yield* Layer.build(sender.layer).pipe(
        Effect.andThen(
          Effect.yieldNow.pipe(
            Effect.repeat({ until: () => receiving && existsSync(startup) })
          )
        ),
        Effect.provide(receiver),
        Effect.scoped,
        timed,
        Effect.timeout("5 seconds")
      );
      assert.match(readFileSync(startup, "utf-8"), /"deliveryFailed":false/u);
      yield* release(token);
    })
  );
