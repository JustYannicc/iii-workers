import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Fiber, Layer, Logger, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer, waitFor } from "iii-effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import {
  HistoryBusyTimeout,
  HistoryFile,
  HistoryIdKey,
  HistoryIdSecretName,
} from "../src/environment.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { readCoverage } from "../src/usage/history-status.ts";
import { HistoryStore } from "../src/usage/history-store.ts";
import { ownWriter } from "../src/usage/own-writer.ts";
import { FIXTURE_NOW as now } from "./fixtures.ts";
import { pricesUrl } from "./history-fixtures.ts";

const key = Redacted.make(Buffer.alloc(32, 1));
const source = "fixture-source";
const route = { source, zone: "UTC" };
const read = { source, pricesUrl, timeZone: route.zone, isEnded: true };
const facts = (model: string): TurnFacts => ({
  model,
  client: "fixture",
  conversation: "fixture",
  instance: "fixture",
  durationMs: 2,
  method: "POST",
  path: "/v1/messages",
  outcome: "completed",
  upstreamSent: true,
  status: 200,
  streamed: false,
  websocket: false,
});

const setup = (ctx: TestContext) => {
  const folder = mkdtempSync(path.join(tmpdir(), "history-"));
  ctx.onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const parent = path.join(folder, "data");
  const file = path.join(parent, "history.sqlite");
  const messages: string[] = [];
  const layer = Layer.mergeAll(
    HistoryStore.layer.pipe(
      Layer.provide(Layer.succeed(HistoryFile)(file)),
      Layer.provide(Layer.succeed(HistoryBusyTimeout)(0))
    ),
    Layer.succeed(HistoryIdSecretName)(undefined),
    Layer.succeed(HistoryIdKey)(key),
    testLayer(),
    TestClock.layer(),
    Logger.layer([
      Logger.make(({ message }) => {
        messages.push(JSON.stringify(message));
      }),
    ])
  );
  return { parent, file, layer, messages };
};

test("the oldest waiting turn goes first when the file is away, with one warning per failure", async (ctx) => {
  const { layer, messages, parent, file } = setup(ctx);
  writeFileSync(parent, "");
  await Effect.runPromise(
    Effect.gen(function* write() {
      yield* TestClock.setTime(now);
      const store = yield* HistoryStore;
      const writer = yield* ownWriter(store, () => route, 2);
      writer.record(route, facts("first"));
      assert.equal(yield* writer.flush, false);
      writer.record(route, facts("second"));
      assert.equal(yield* writer.flush, false);
      writer.record(route, facts("third"));
      rmSync(parent);
      mkdirSync(parent);
      assert.equal(yield* writer.flush, true);
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        assert.deepEqual(
          db
            .prepare("SELECT model FROM events ORDER BY model")
            .all()
            .map((row) => row.model),
          ["second", "third"]
        );
      } finally {
        db.close();
      }
      assert.equal(
        messages.filter((message) => message.includes("history failed")).length,
        1
      );
      assert.ok(messages.some((message) => message.includes("dropped 1")));
      assert.ok(messages.every((message) => !message.includes(parent)));
    }).pipe(Effect.provide(layer))
  );
});

test("a locked file and a calendar rebuild leave the turn waiting, with its original time", async (ctx) => {
  const { layer, file } = setup(ctx);
  await Effect.runPromise(
    Effect.gen(function* write() {
      yield* TestClock.setTime(now);
      const store = yield* HistoryStore;
      const dbWrite = store.withKey(key);
      const writer = yield* ownWriter(store, () => route);
      writer.record(route, facts("first"));
      assert.ok(yield* writer.flush);
      const lock = new DatabaseSync(file);
      try {
        lock.exec("BEGIN IMMEDIATE");
        writer.record(route, facts("second"));
        assert.equal(yield* writer.flush, false);
        lock.exec("ROLLBACK");
        const zone = "America/New_York";
        assert.ok(yield* dbWrite("rebucketBatch", source, zone));
        assert.equal(yield* writer.flush, false);
        yield* TestClock.adjust("1 minute");
        assert.equal(yield* dbWrite("rebucketBatch", source, zone), false);
        assert.ok(yield* writer.flush);
        const status = yield* store("status", {
          ...read,
          counting: store.live.current?.(source),
        });
        assert.equal(status.timezone, zone);
        assert.equal(status.liveRows, 2);
        assert.equal(status.lastAt, new Date(now).toISOString());
        assert.equal(status.endedAt, undefined);
        assert.equal(
          lock.prepare("SELECT count(DISTINCT day) AS n FROM events").get()?.n,
          1
        );
        assert.deepEqual(readCoverage(lock, source), [
          { from: now, to: now + 60_000 },
        ]);
      } finally {
        lock.close();
      }
    }).pipe(Effect.provide(layer))
  );
});

test("idle time is saved only while the socket is in use and shutdown drains the final turn", async (ctx) => {
  const { layer, file } = setup(ctx);
  await Effect.runPromise(
    Effect.gen(function* write() {
      yield* TestClock.setTime(now);
      const store = yield* HistoryStore;
      let enabled = true;
      const writer = yield* ownWriter(store, () =>
        enabled ? route : undefined
      );
      writer.record(route, facts("first"));
      const fiber = yield* writer.run.pipe(Effect.forkChild);
      yield* waitFor(
        "the first turn",
        () => store.live.current?.(source) !== undefined
      );
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        yield* TestClock.adjust("2 minutes");
        yield* waitFor(
          "the idle time to reach SQLite",
          () => readCoverage(db, source)[0]?.to === now + 120_000
        );
        enabled = false;
        assert.equal(store.live.current?.(source), undefined);
        yield* TestClock.adjust("1 minute");
        enabled = true;
        writer.record(route, facts("second"));
        writer.close();
        yield* Fiber.join(fiber);
        assert.deepEqual(readCoverage(db, source), [
          { from: now, to: now + 120_000 },
          { from: now + 180_000, to: now + 180_000 },
        ]);
      } finally {
        db.close();
      }
    }).pipe(Effect.provide(layer))
  );
});
