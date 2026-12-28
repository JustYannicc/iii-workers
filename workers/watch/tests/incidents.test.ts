import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { evaluate, initialize, openIncidents } from "../src/incidents.ts";
import {
  acknowledge,
  claim,
  enqueueDigest,
  inspectFailed,
} from "../src/outbox.ts";

const at = 1_797_000_000_000;
const warning = {
  details: "Capacity is projected to run short before the next reset.",
  kind: "capacity",
  provider: "alpha",
  severity: "warning" as const,
};
const observedProviders = ["alpha"];

const inTransaction = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
) =>
  Effect.gen(function* withTransaction() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(effect);
  });

const harness = () => {
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(live)));
  return { run };
};

test("warning incidents need two samples, pause on unknown data, and recover after three healthy samples", async () => {
  const { run } = harness();
  const result = await run(
    Effect.gen(function* flow() {
      yield* initialize;
      yield* inTransaction(
        evaluate({ at, observedProviders, signals: [warning] })
      );
      assert.deepEqual(yield* openIncidents, []);
      yield* inTransaction(
        evaluate({ at: at + 60_000, observedProviders, signals: [warning] })
      );
      const opened = yield* openIncidents;
      assert.equal(opened.length, 1);
      assert.equal(opened[0]?.openedAt, at + 60_000);
      const opening = yield* inTransaction(
        claim({ owner: "sender-a", now: at + 60_000, leaseMs: 30_000 })
      );
      assert.ok(opening);
      assert.equal(opening.kind, "incident");
      const delivered = yield* inTransaction(
        acknowledge({
          attempt: opening.attempt,
          eventId: opening.eventId,
          owner: "sender-a",
          now: at + 60_001,
          result: { kind: "sent", threadTs: "1710000000.000100" },
        })
      );
      assert.equal(delivered, true);

      yield* inTransaction(
        evaluate({
          at: at + 120_000,
          observedProviders,
          signals: [{ ...warning, state: "unknown" }],
        })
      );
      yield* inTransaction(
        evaluate({ at: at + 180_000, observedProviders: [], signals: [] })
      );
      assert.equal((yield* openIncidents).length, 1);

      yield* inTransaction(
        evaluate({ at: at + 240_000, observedProviders, signals: [] })
      );
      assert.equal((yield* openIncidents).length, 1);
      yield* inTransaction(
        evaluate({ at: at + 300_000, observedProviders, signals: [] })
      );
      assert.equal((yield* openIncidents).length, 1);
      yield* inTransaction(
        evaluate({ at: at + 360_000, observedProviders, signals: [] })
      );
      assert.deepEqual(yield* openIncidents, []);
      return yield* inTransaction(
        claim({ owner: "sender-a", now: at + 360_000, leaseMs: 30_000 })
      );
    })
  );
  assert.ok(result);
  assert.equal(result.kind, "recovery");
  assert.equal(result.threadTs, "1710000000.000100");
  const payload = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ action: Schema.String, eventId: Schema.String })
    )
  )(result.payload);
  assert.equal(payload.action, "recovered");
  assert.equal(payload.eventId, result.eventId);
});

test("recovery never repeats a legacy sample time or key", async () => {
  const { run } = harness();
  const events = await run(
    Effect.gen(function* restoreOldAlarm() {
      yield* initialize;
      const sql = yield* SqlClient.SqlClient;
      yield* inTransaction(
        evaluate({
          at,
          observedProviders: ["pool"],
          signals: [
            {
              provider: "pool",
              kind: "heartbeat",
              severity: "critical",
              details: "No recent inventory.",
            },
          ],
        })
      );
      yield* sql`UPDATE watch_incidents SET details='Last sample PRIVATE-TIME', signal_key='PRIVATE-KEY' WHERE kind='heartbeat'`;
      for (const index of [1, 2, 3]) {
        yield* inTransaction(
          evaluate({
            at: at + index * 60_000,
            observedProviders: ["pool"],
            signals: [],
          })
        );
      }
      return yield* sql<{
        payload: string;
      }>`SELECT payload FROM watch_outbox WHERE kind='recovery'`;
    })
  );
  assert.equal(events.length, 1);
  const [event] = events;
  assert.ok(event);
  assert.doesNotMatch(event.payload, /PRIVATE-|Last sample/u);
  assert.equal(
    Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          details: Schema.String,
          openedAt: Schema.Null,
          key: Schema.Literal(""),
        })
      )
    )(event.payload).details,
    "Provider inventory is reporting again."
  );
});

test("a lost delivery lease is reclaimed with the same id and rejects a stale acknowledgement", async () => {
  const { run } = harness();
  const result = await run(
    Effect.gen(function* replay() {
      yield* initialize;
      const first = yield* inTransaction(
        enqueueDigest({ key: "week-1", at, text: "Synthetic digest" })
      );
      const duplicate = yield* inTransaction(
        enqueueDigest({ key: "week-1", at, text: "Synthetic digest" })
      );
      assert.equal(duplicate.duplicate, true);
      assert.equal(duplicate.eventId, first.eventId);

      const claimed = yield* inTransaction(
        claim({ owner: "sender-a", now: at, leaseMs: 30_000 })
      );
      assert.ok(claimed);
      const recovered = yield* inTransaction(
        claim({ owner: "sender-b", now: at + 30_001, leaseMs: 30_000 })
      );
      assert.ok(recovered);
      assert.equal(recovered.eventId, claimed.eventId);
      assert.equal(recovered.attempt, 2);
      const staleAck = yield* inTransaction(
        acknowledge({
          attempt: claimed.attempt,
          eventId: claimed.eventId,
          owner: "sender-a",
          now: at + 30_002,
          result: { kind: "sent" },
        })
      );
      assert.equal(staleAck, false);
      const retry = yield* inTransaction(
        acknowledge({
          attempt: recovered.attempt,
          eventId: recovered.eventId,
          owner: "sender-b",
          now: at + 30_002,
          result: { failure: "transient", kind: "failed" },
        })
      );
      assert.equal(retry, true);
      assert.equal(
        yield* inTransaction(
          claim({ owner: "sender-c", now: at + 90_000, leaseMs: 30_000 })
        ),
        undefined
      );
      const third = yield* inTransaction(
        claim({ owner: "sender-c", now: at + 90_002, leaseMs: 30_000 })
      );
      assert.ok(third);
      assert.equal(third.eventId, first.eventId);
      const sent = yield* inTransaction(
        acknowledge({
          attempt: third.attempt,
          eventId: third.eventId,
          owner: "sender-c",
          now: at + 90_003,
          result: { kind: "sent" },
        })
      );
      assert.equal(sent, true);
      return first.eventId;
    })
  );
  assert.match(result, /^[0-9a-f-]{36}$/iu);
});

test("a dead opening delivery blocks recovery updates and appears in failure inspection", async () => {
  const { run } = harness();
  const result = await run(
    Effect.gen(function* deadLetter() {
      yield* initialize;
      yield* inTransaction(
        evaluate({
          at,
          observedProviders,
          signals: [{ ...warning, severity: "critical" }],
        })
      );
      const opened = yield* inTransaction(
        claim({ owner: "sender", now: at, leaseMs: 30_000 })
      );
      assert.ok(opened);
      yield* inTransaction(
        acknowledge({
          attempt: opened.attempt,
          eventId: opened.eventId,
          owner: "sender",
          now: at + 1,
          result: { failure: "permanent", kind: "failed" },
        })
      );
      for (let healthy = 1; healthy <= 3; healthy += 1) {
        yield* inTransaction(
          evaluate({
            at: at + healthy * 60_000,
            observedProviders,
            signals: [],
          })
        );
      }
      const recovery = yield* inTransaction(
        claim({ owner: "sender-2", now: at + 200_000, leaseMs: 30_000 })
      );
      const failed = yield* inTransaction(inspectFailed());
      return { failed, recovery };
    })
  );
  assert.equal(result.recovery, undefined);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0]?.failure, "permanent");
});

test("missing planning evidence pauses reserve recovery without suppressing restored connections", async () => {
  const { run } = harness();
  const open = await run(
    Effect.gen(function* recoverIndependently() {
      yield* initialize;
      const signals = ["reserve", "disconnected"].map((kind) => ({
        ...warning,
        severity: "critical" as const,
        kind,
      }));
      yield* inTransaction(evaluate({ at, observedProviders, signals }));
      const paused = new Map([["alpha", new Set(["reserve"])]]);
      for (let tick = 1; tick <= 3; tick += 1) {
        yield* inTransaction(
          evaluate({
            at: at + tick * 60_000,
            observedProviders,
            paused,
            signals: [],
          })
        );
      }
      return yield* openIncidents;
    })
  );
  assert.deepEqual(
    open.map((incident) => incident.kind),
    ["reserve"]
  );
});

test("only the matching connection can clear a disconnected account", async () => {
  const { run } = harness();
  await run(
    Effect.gen(function* recoverAccount() {
      yield* initialize;
      const signal = {
        ...warning,
        kind: "disconnected",
        severity: "critical" as const,
        key: "opaque",
      };
      yield* inTransaction(
        evaluate({ at, observedProviders, signals: [signal] })
      );
      for (let tick = 1; tick <= 6; tick += 1) {
        const open = yield* inTransaction(
          evaluate({
            at: at + tick * 60_000,
            observedProviders,
            signals: [],
            connected: new Set([tick <= 3 ? "different" : "opaque"]),
          })
        );
        assert.equal(open.length, tick < 6 ? 1 : 0);
      }
    })
  );
});

test("unobserved alarms and repeated evaluations cannot establish recovery", async () => {
  const { run } = harness();
  await run(
    Effect.gen(function* checkEvidence() {
      yield* initialize;
      const sql = yield* SqlClient.SqlClient;
      const failure = {
        ...warning,
        kind: "failures",
        severity: "critical" as const,
      };
      const expiry = { ...failure, kind: "readings" };
      const progress = sql`SELECT healthy_samples,state FROM watch_incidents WHERE kind='failures'`;
      yield* inTransaction(
        evaluate({ at, observedProviders, signals: [failure] })
      );
      for (const tick of [1, 2, 3]) {
        yield* inTransaction(
          evaluate({
            at: at + tick * 60_000,
            observedProviders: ["other"],
            signals: [expiry],
          })
        );
      }
      assert.deepEqual(yield* progress, [
        { healthy_samples: 0, state: "open" },
      ]);
      assert.equal((yield* openIncidents).length, 2);
      for (const tick of [4, 4, 5]) {
        yield* inTransaction(
          evaluate({ at: at + tick * 60_000, observedProviders, signals: [] })
        );
      }
      assert.deepEqual(yield* progress, [
        { healthy_samples: 2, state: "open" },
      ]);
      yield* inTransaction(
        evaluate({ at: at + 360_000, observedProviders, signals: [] })
      );
      assert.deepEqual(yield* progress, [
        { healthy_samples: 3, state: "closed" },
      ]);
      assert.deepEqual(
        yield* sql`SELECT 1 FROM watch_outbox WHERE attempts<>0`,
        []
      );
    })
  );
});

const critical = { ...warning, severity: "critical" as const };
type Check = "low" | "out" | "short" | "well";
// One check a minute, and what was told after them.
const told = async (checks: readonly Check[], gap = 60_000) => {
  const { run } = harness();
  return await run(
    Effect.gen(function* watch() {
      yield* initialize;
      for (const [i, check] of checks.entries()) {
        const signals = {
          low: [warning],
          out: [critical],
          short: [],
          well: [],
        };
        yield* inTransaction(
          evaluate({
            at: at + i * gap,
            observedProviders,
            short: new Set(check === "short" ? observedProviders : []),
            signals: signals[check],
          })
        );
      }
      const sql = yield* SqlClient.SqlClient;
      const sent = yield* sql<{
        payload: string;
      }>`SELECT payload FROM watch_outbox ORDER BY created_at`;
      const read = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({ action: Schema.String, severity: Schema.String })
        )
      );
      return sent.map(({ payload }) => {
        const { action, severity } = read(payload);
        return `${severity} ${action}`;
      });
    })
  );
};

test("a pool that is still short neither warns sooner nor recovers", async () => {
  // Two warnings have to follow each other.
  assert.deepEqual(await told(["low", "short", "low"]), []);
  assert.deepEqual(await told(["low", "low"]), ["warning opened"]);
  // So do three good checks.
  assert.deepEqual(
    await told(["low", "low", "well", "well", "short", "well", "well"]),
    ["warning opened"]
  );
  assert.deepEqual(
    await told(["low", "low", "short", "well", "well", "well"]),
    ["warning opened", "warning recovered"]
  );
});

test("only what gets worse is said at once, and a reminder says what is true then", async () => {
  assert.deepEqual(await told(["low", "low", "out", "low", "out", "low"]), [
    "warning opened",
    "critical updated",
  ]);
  const sixHours = 6 * 60 * 60_000;
  assert.deepEqual(await told(["out", "low", "out"], sixHours), [
    "critical opened",
    "warning updated",
    "critical updated",
  ]);
});
