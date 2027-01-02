import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  BigDecimal,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Schema,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { call, memoryState, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { capsList } from "../src/cap-contract.ts";
import { capsListLive } from "../src/cap-list.ts";
import { turnPrices } from "../src/cap-prices.ts";
import { makeCaps } from "../src/cap-state.ts";
import { readTurn } from "../src/cap-usage.ts";
import { HistoryFile, HistoryPricesUrl } from "../src/environment.ts";
import { LIMITS_TIMING } from "../src/limits-door.ts";
import { settings } from "../src/settings.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { HistoryStore } from "../src/usage/history-store.ts";
import { refreshPrices } from "../src/usage/prices.ts";
import { cap } from "./cap-door-fixture.ts";
import { bearer, KEYS, limitsDoor, raw } from "./limits-door-fixture.ts";

const feed = {
  openai: {
    models: {
      example: {
        cost: { input: 2, output: 4 },
        limit: { context: 40, output: 10 },
      },
    },
  },
};
const facts: TurnFacts = {
  client: "example",
  conversation: "turn",
  durationMs: 1,
  instance: "main",
  method: "POST",
  model: "example",
  outcome: "completed",
  path: "/v1/responses",
  streamed: false,
  transport: "http",
  websocket: false,
};
const measured = { ...facts, tokens: { input: 2, output: 1 } };
const entry = { ...cap, costUsd: 0.001, tokens: 500, requests: 3 };
const config = settings.of(
  Schema.decodeUnknownSync(settings.schema)({ caps: [entry] })
);
const responses = (next: () => Response) =>
  Layer.succeed(HttpClient.HttpClient)(
    HttpClient.make((req) =>
      Effect.succeed(HttpClientResponse.fromWeb(req, next()))
    )
  );
const outage = () => new Response(null, { status: 503 });
const good = () => Response.json(feed);
const stale = (at: number) => ({
  pricesStale: true,
  pricesSince: new Date(at).toISOString(),
});

test("expired prices survive failure and an empty refresh, mark both reads, and retry until fresh", async () => {
  const state = memoryState();
  const start = (Math.floor(Date.now() / 86_400_000) - 1) * 86_400_000;
  const replies = [good, outage, () => Response.json({}), good];
  const layer = serve(capsListLive).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        config,
        TestClock.layer(),
        testLayer({ state }),
        responses(() => (replies.shift() ?? outage)())
      )
    )
  );
  await Effect.runPromise(
    Effect.gen(function* staleSpend() {
      yield* TestClock.setTime(start);
      const admit = yield* makeCaps;
      const usage: TurnFacts[] = [];
      const spend = (answer: TurnFacts) =>
        Effect.gen(function* turn() {
          const result = yield* admit(entry);
          assert.ok("finish" in result);
          yield* result.finish(answer, { candidates: 1 }, (record) => {
            usage.push(record);
          });
        });
      yield* spend(measured);
      assert.equal(usage[0]?.pricesStale, undefined);
      yield* TestClock.adjust("1 day");
      yield* spend(measured);
      assert.partialDeepStrictEqual(usage[1], stale(start));
      yield* TestClock.adjust("30 seconds");
      yield* spend(facts);
      assert.partialDeepStrictEqual(usage[2], {
        ...stale(start),
        chargedInput: 40,
        chargedOutput: 10,
        estimatedUsd: 0.00012,
      });
      yield* TestClock.adjust("30 seconds");
      yield* spend(measured);
      assert.equal(usage[3]?.pricesStale, undefined);
      const list = yield* call(capsList, {});
      assert.partialDeepStrictEqual(list.caps[0], {
        ...stale(start),
        measured: { requests: 2, tokens: 6, costUsd: 0.000016 },
        estimated: { requests: 1, tokens: 50, costUsd: 0.00012 },
      });
      assert.equal(replies.length, 0);
      yield* TestClock.adjust("1 day");
      assert.equal((yield* call(capsList, {})).caps[0]?.pricesStale, undefined);
    }).pipe(Effect.provide(layer))
  );
  const door = await limitsDoor({
    timing: { ...LIMITS_TIMING, refreshMs: 50 },
    caps: [{ ...entry, showPoolLimits: true }],
    state,
  });
  try {
    await Effect.runPromise(
      Effect.gen(function* read() {
        yield* Layer.build(door.layer);
        const response = Effect.promise(
          async () =>
            await raw(door.port, "/v1/iii/limits", bearer(KEYS.narrow)).catch(
              () => null
            )
        );
        yield* waitFor(
          "the caller's limits",
          response.pipe(Effect.map((value) => value?.status === 200))
        );
        const answer = yield* response;
        assert.ok(answer);
        assert.partialDeepStrictEqual(JSON.parse(answer.text), {
          cap: { ...stale(start), estimated: { tokens: 50 } },
        });
      }).pipe(Effect.scoped)
    );
  } finally {
    door.close();
  }
});

test("a cold door can price from the history snapshot, including limits, after a failed refresh", async (context) => {
  const folder = mkdtempSync(path.join(tmpdir(), "gateway-catalogue-"));
  context.onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const db = HistoryStore.layer.pipe(
    Layer.provide(
      Layer.succeed(HistoryFile)(path.join(folder, "history.sqlite"))
    )
  );
  const at = Date.parse("2026-03-08T05:00:00Z");
  const save = async (time: number, answer: () => Response) => {
    await Effect.runPromise(
      Effect.gen(function* saveSnapshot() {
        yield* TestClock.setTime(time);
        const store = (yield* HistoryStore).withKey(
          Redacted.make(Buffer.alloc(32, 1))
        );
        yield* refreshPrices(store, yield* HistoryPricesUrl, 3, time);
      }).pipe(
        Effect.provide(Layer.mergeAll(db, responses(answer), TestClock.layer()))
      )
    );
  };
  await save(at, good);
  await save(at + 86_400_000, outage);
  await Effect.runPromise(
    Effect.gen(function* restart() {
      const prices = yield* turnPrices;
      const result = yield* readTurn(facts, { candidates: 1 }, prices);
      assert.partialDeepStrictEqual(result.facts, {
        ...stale(at),
        chargedInput: 40,
        chargedOutput: 10,
      });
      assert.ok(result.costUsd !== null);
      assert.equal(BigDecimal.toNumberUnsafe(result.costUsd), 0.00012);
    }).pipe(Effect.provide(Layer.mergeAll(db, config, responses(outage))))
  );
});

test("a slow catalogue leaves the key available for another admission without losing the reserved slot", async () => {
  const started = Deferred.makeUnsafe<undefined>();
  const release = Deferred.makeUnsafe<undefined>();
  const slow = HttpClient.make((req) =>
    Effect.gen(function* pause() {
      yield* Deferred.succeed(started, undefined);
      yield* Deferred.await(release);
      return HttpClientResponse.fromWeb(req, good());
    })
  );
  await Effect.runPromise(
    Effect.gen(function* check() {
      const admit = yield* makeCaps;
      const limit = { ...entry, requests: 2 };
      const first = yield* admit(limit);
      assert.ok("finish" in first);
      const saving = yield* first.finish(measured).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const second = yield* admit(limit).pipe(Effect.timeout("1 second"));
      assert.ok("finish" in second);
      assert.partialDeepStrictEqual(yield* admit(limit), { status: 429 });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(saving);
      yield* second.finish(measured);
      assert.partialDeepStrictEqual(yield* admit(limit), { status: 429 });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          config,
          testLayer(),
          Layer.succeed(HttpClient.HttpClient)(slow)
        )
      )
    )
  );
});
