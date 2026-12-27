// What a channel gets while a recorded pool is checked every minute, by the
// monitor's own reading, alarms, incidents and delivery. Left out is what the
// monitor does about single accounts, missed captures and its own replacement.
import assert from "node:assert/strict";

import type { PGliteInterface } from "@electric-sql/pglite";
import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";

import { alerts, pausedRecoveries } from "../src/alarms.ts";
import type { RecordedMinute } from "../src/contracts.ts";
import { deliver } from "../src/delivery.ts";
import { evaluate, initialize, openIncidents } from "../src/incidents.ts";
import type { Signal } from "../src/incidents.ts";
import { monitorReadings } from "../src/monitor-readings.ts";
import { Publishing } from "../src/notice.ts";
import type { Target } from "../src/notice.ts";
import { acknowledge, claim } from "../src/outbox.ts";
import { minute, start } from "./claude-data.ts";
import { pgliteClient } from "./support/pglite.ts";

const hour = 60 * minute;
const target: Target = {
  channel: "C01234567",
  functionId: "slack::chat::post-message",
  owner: "Operations",
  providers: ["claude", "codex"],
  runbookUrl: "https://example.org/runbook",
  signInUrl: "https://example.org/sign-in",
};
const readPost = Schema.decodeUnknownSync(
  Schema.Struct({
    text: Schema.String,
    thread_ts: Schema.optionalKey(Schema.String),
  })
);

/** The local time of a message, in hours since the first minute. */
export interface Message {
  readonly at: number;
  readonly text: string;
  /** Whether it was posted in the thread of an earlier one. */
  readonly reply: boolean;
}

/** The first hour is only history, because no rate is known before it is over.
 * `before` are the alarms of its last two minutes, which is how long it takes to
 * open a warning. */
export const sentMessages = async (
  postgres: PGliteInterface,
  rows: readonly (typeof RecordedMinute.Type)[],
  before: readonly Signal[] = []
) => {
  const messages: Message[] = [];
  const states: string[] = [];
  const live = Layer.merge(
    pgliteClient(postgres),
    testLayer({
      intercept: ({ functionId, payload }, proceed) => {
        if (functionId !== target.functionId) {
          return proceed;
        }
        const post = readPost(payload);
        const [text = ""] = post.text.split("\n");
        messages.push({ at: 0, reply: post.thread_ts !== undefined, text });
        return Effect.succeed({
          channel: target.channel,
          ok: true,
          ts: "1710000000.000200",
        });
      },
      name: "watch",
    })
  );
  const deliverDue = (now: number) =>
    Effect.gen(function* sendAll() {
      const sql = yield* SqlClient.SqlClient;
      // A notice is due by the database's clock, whatever day is made up.
      const lease = {
        leaseMs: 30_000,
        notices: true,
        now: Date.now() + minute,
        owner: "sender",
      };
      let item = yield* sql.withTransaction(claim(lease));
      while (item) {
        const from = messages.length;
        const result = yield* deliver(item, target);
        const [message] = messages.splice(from);
        assert.ok(message);
        messages.push({ ...message, at: (now - start) / hour });
        const { attempt, eventId } = item;
        yield* sql.withTransaction(
          acknowledge({ attempt, eventId, now, owner: "sender", result })
        );
        item = yield* sql.withTransaction(claim(lease));
      }
    });
  await Effect.runPromise(
    Effect.gen(function* watchMinutes() {
      yield* initialize;
      const sql = yield* SqlClient.SqlClient;
      const projection = { asOf: null, enrolled: null, stages: [] };
      const first = rows.at(60);
      assert.ok(first);
      for (const at of before.length > 0
        ? [first.at - 2 * minute, first.at - minute]
        : []) {
        const observedProviders = before.map((signal) => signal.provider);
        yield* sql.withTransaction(
          evaluate({ at, observedProviders, signals: before }).pipe(
            Effect.provideService(Publishing, {
              capture: null,
              now: at,
              projection,
              routes: [],
            })
          )
        );
        yield* deliverDue(at);
      }
      let from = 0;
      for (const [i, row] of rows.entries()) {
        if (row.at < first.at) {
          continue;
        }
        const now = row.at + 14_000;
        while ((rows[from]?.at ?? now) < now - 62 * minute) {
          from += 1;
        }
        yield* TestClock.setTime(now);
        const latest = monitorReadings(
          rows.slice(from, i + 1),
          now,
          undefined,
          yield* openIncidents
        );
        const evidence = {
          ...latest,
          annualLimit: null,
          breaches: new Set<string>(),
          failures: null,
          missing: false,
          projection,
        };
        const { providers } = latest.status;
        states.push(providers[0]?.state ?? "none");
        yield* sql.withTransaction(
          evaluate({
            at: Math.floor(now / minute) * minute,
            observedProviders: providers.map((p) => p.provider),
            paused: pausedRecoveries({
              ...evidence,
              unverifiedReadings: latest.between,
            }),
            short: latest.short,
            signals: alerts(evidence).filter(
              (signal) =>
                signal.kind !== "readings" ||
                !latest.unconfirmed.has(signal.provider)
            ),
          }).pipe(
            Effect.provideService(Publishing, {
              capture: latest.status.asOf,
              now,
              projection,
              routes: latest.routes,
            })
          )
        );
        yield* deliverDue(now);
      }
    }).pipe(Effect.provide(Layer.merge(live, TestClock.layer())))
  );
  return { messages, states };
};
