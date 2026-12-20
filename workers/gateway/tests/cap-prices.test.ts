import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { BigDecimal, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { readTurn, turnPrices } from "../src/cap-usage.ts";
import { settings } from "../src/settings.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { usageReader } from "../src/usage.ts";
import { claimPriceRefresh, savePrices } from "../src/usage/history-db.ts";

const limit = { context: 300_000, output: 200 };
const cost = { input: 2, output: 4, cache_write: 3, cache_read: 1 };
const premium = { input: 4, output: 8, cache_write: 10 };
const tiered = {
  ...cost,
  tiers: [{ ...premium, tier: { type: "context", size: 250_000 } }],
  context_over_200k: premium,
};
const feed = {
  google: { models: { "gemini-example": { limit, cost: tiered } } },
  openai: {
    models: {
      o3: { limit, cost },
      "o4-mini": { limit, cost },
      legacy: { limit, cost: { ...cost, context_over_200k: premium } },
      shared: { limit, cost },
      partial: { cost },
    },
  },
  other: {
    models: {
      "gemini-example": { limit, cost },
      o3: { limit, cost: premium },
      "o4-mini": { limit, cost: premium },
      shared: { limit, cost: premium },
    },
  },
};
const facts: TurnFacts = {
  client: "example",
  conversation: "turn",
  durationMs: 1,
  instance: "main",
  method: "POST",
  model: "gemini-example",
  outcome: "completed",
  path: "/v1/responses",
  streamed: false,
  websocket: false,
};
const run = (body: () => object | null | undefined = () => feed) =>
  Layer.mergeAll(
    TestClock.layer(),
    settings.of(Schema.decodeUnknownSync(settings.schema)({})),
    Layer.succeed(HttpClient.HttpClient)(
      HttpClient.make((req) => {
        const data = body();
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            req,
            Response.json(data, { status: data === null ? 503 : 200 })
          )
        );
      })
    )
  );
const dollars = (amount: BigDecimal.BigDecimal | null) =>
  amount === null ? null : BigDecimal.toNumberUnsafe(amount);

test("explicit context tiers override the legacy threshold and include cached input, with a legacy-only fallback", async () => {
  await Effect.runPromise(
    Effect.gen(function* tieredPrices() {
      const prices = yield* turnPrices;
      for (const [model, boundary] of [
        ["gemini-example", 250_000],
        ["legacy", 200_000],
      ] as const) {
        const bill = (input: number) =>
          readTurn(
            { ...facts, model, tokens: { input, output: 3, cacheWrite: 10 } },
            {},
            prices
          );
        assert.equal(
          dollars((yield* bill(boundary)).costUsd),
          ((boundary - 10) * 2 + 30 + 12) / 1e6
        );
        assert.equal(
          dollars((yield* bill(boundary + 1)).costUsd),
          ((boundary - 9) * 4 + 100 + 24) / 1e6
        );
      }
    }).pipe(Effect.provide(run()))
  );
});

test("OpenAI reasoning ids use their own vendor, ambiguous ids use the dearest quote, chat writes pay cache write", async () => {
  const reader = usageReader(false);
  reader.feed(
    Buffer.from(
      JSON.stringify({
        usage: {
          prompt_tokens: 10,
          completion_tokens: 2,
          prompt_tokens_details: { cache_write_tokens: 5 },
        },
      })
    )
  );
  const tokens = reader.done();
  assert.equal(tokens.cacheWrite, 5);
  await Effect.runPromise(
    Effect.gen(function* mapping() {
      const prices = yield* turnPrices;
      for (const model of ["o3", "o4-mini", "shared"]) {
        const result = yield* readTurn({ ...facts, model, tokens }, {}, prices);
        assert.equal(
          dollars(result.costUsd),
          model === "shared" ? 0.000086 : 0.000033
        );
      }
    }).pipe(Effect.provide(run()))
  );
});

test("unreadable generation and errors can spend a full context and several outputs, while reads and refused upgrades cost zero", async () => {
  await Effect.runPromise(
    Effect.gen(function* estimate() {
      const prices = yield* turnPrices;
      for (const status of [200, 429, 502]) {
        const result = yield* readTurn(
          { ...facts, status },
          { candidates: 3 },
          prices
        );
        assert.equal(result.tokens, 300_600);
        assert.equal(dollars(result.costUsd), 3.0048);
        assert.partialDeepStrictEqual(result.facts, {
          usageEstimated: true,
          estimateReason: "usage_unreadable",
          chargedInput: 300_000,
          chargedOutput: 600,
          estimatedUsd: 3.0048,
        });
      }
      for (const free of [
        { path: "/v1/messages/count_tokens" },
        { method: "GET", path: "/v1/models/id" },
        { method: "GET", path: "/v1beta/models/id" },
        { websocket: true, status: 403 },
      ]) {
        const result = yield* readTurn({ ...facts, ...free }, {}, prices);
        assert.equal(result.tokens, 0);
        assert.equal(dollars(result.costUsd), 0);
        assert.equal(result.facts.usageEstimated, undefined);
      }
      const socket = yield* readTurn(
        { ...facts, websocket: true },
        { input: 4, output: 250 },
        prices
      );
      assert.equal(socket.tokens, 300_250);
      assert.equal(socket.facts.estimateReason, "socket_without_usage");
      assert.equal(socket.facts.estimatedUsd, 3.002);
      for (const model of ["partial", "absent"]) {
        const result = yield* readTurn(
          { ...facts, model },
          { input: 1, candidates: 1 },
          prices
        );
        assert.equal(result.tokens, null);
        assert.equal(result.costUsd, null);
        assert.equal(
          result.facts.estimateReason,
          model === "partial" ? "unknown_limits" : "unknown_model"
        );
      }
    }).pipe(Effect.provide(run()))
  );
});

test("a failed and an empty catalogue retry after 30 seconds, then a good one is reused", async () => {
  const answers = [null, {}, feed];
  let reads = 0;
  await Effect.runPromise(
    Effect.gen(function* retry() {
      const prices = yield* turnPrices;
      for (const expected of [1, 2]) {
        assert.equal(yield* prices, undefined);
        yield* TestClock.adjust("29 seconds");
        assert.equal(yield* prices, undefined);
        assert.equal(reads, expected);
        yield* TestClock.adjust("1 second");
      }
      assert.ok(yield* prices);
      yield* TestClock.adjust("23 hours");
      assert.ok(yield* prices);
      assert.equal(reads, 3);
    }).pipe(
      Effect.provide(
        run(() => {
          reads += 1;
          return answers.shift();
        })
      )
    )
  );
});

test("a failed history refresh keeps the last good snapshot and permits a short retry", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE prices(catalog TEXT PRIMARY KEY, attempted INTEGER NOT NULL, data TEXT)"
    );
    assert.ok(claimPriceRefresh(db, "test", 0));
    savePrices(db, "test", "good", 0);
    const day = 86_400_000;
    assert.ok(claimPriceRefresh(db, "test", day));
    savePrices(db, "test", null, day);
    assert.equal(db.prepare("SELECT data FROM prices").get()?.data, "good");
    assert.ok(!claimPriceRefresh(db, "test", day + 29_999));
    assert.ok(claimPriceRefresh(db, "test", day + 30_000));
  } finally {
    db.close();
  }
});
