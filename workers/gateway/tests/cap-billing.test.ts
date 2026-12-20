import assert from "node:assert/strict";

import { BigDecimal, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { test } from "vitest";

import { turnPrices } from "../src/cap-prices.ts";
import { readTurn } from "../src/cap-usage.ts";
import { settings } from "../src/settings.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { usageReader } from "../src/usage.ts";

const limit = { context: 100, output: 10 };
const standard = {
  limit,
  cost: { input: 2, output: 4, cache_read: 1, cache_write: 3 },
};
const expensive = { limit, cost: { input: 5, output: 10 } };
const catalogue = {
  google: { models: { "gemini-example": standard } },
  openai: { models: { standard, expensive } },
  anthropic: { models: { "claude-example": standard } },
};
const layer = Layer.mergeAll(
  settings.of(Schema.decodeUnknownSync(settings.schema)({})),
  Layer.succeed(HttpClient.HttpClient)(
    HttpClient.make((req) =>
      Effect.succeed(HttpClientResponse.fromWeb(req, Response.json(catalogue)))
    )
  )
);
const facts: TurnFacts = {
  client: "test",
  conversation: "example",
  instance: "main",
  method: "POST",
  outcome: "completed",
  path: "/v1/responses",
  streamed: false,
  transport: "http",
  websocket: false,
  durationMs: 1,
  status: 200,
};
const measured = { ...facts, tokens: { input: 10, output: 2 } };
const dollars = (value: BigDecimal.BigDecimal | null) => {
  assert.ok(value !== null);
  return BigDecimal.toNumberUnsafe(value);
};

test("the request covers an unlisted answer version and differing priced models use the dearer quote", async () => {
  await Effect.runPromise(
    Effect.gen(function* rates() {
      const prices = yield* turnPrices;
      for (const [answered, requested, charge] of [
        ["dated", "standard", 28],
        ["standard", "expensive", 70],
        ["expensive", "standard", 70],
      ] as const) {
        const result = yield* readTurn(
          { ...measured, model: answered },
          { model: requested },
          prices
        );
        assert.equal(dollars(result.costUsd), charge / 1e6);
        assert.equal(result.facts.model, answered);
      }
      const bounded = yield* readTurn(
        { ...facts, model: "dated" },
        { model: "standard", candidates: 2 },
        prices
      );
      assert.equal(bounded.tokens, 120);
      assert.equal(dollars(bounded.costUsd), 0.00038);
    }).pipe(Effect.provide(layer))
  );
});

test("Claude Responses prices unclassified input as cache creation, but honors explicit writes, zero and cache reads", async () => {
  await Effect.runPromise(
    Effect.gen(function* cacheWrites() {
      const prices = yield* turnPrices;
      for (const [details, millionths] of [
        [{ cached_tokens: 2 }, 34],
        [{ cached_tokens: 2, cache_write_tokens: 0 }, 26],
        [{ cached_tokens: 2, cache_write_tokens: 4 }, 30],
      ] as const) {
        const reader = usageReader(false);
        reader.feed(
          Buffer.from(
            JSON.stringify({
              model: "claude-example",
              usage: {
                input_tokens: 10,
                output_tokens: 2,
                input_tokens_details: details,
              },
            })
          )
        );
        const { model, ...tokens } = reader.done();
        assert.ok(model !== undefined);
        const result = yield* readTurn({ ...facts, model, tokens }, {}, prices);
        assert.equal(result.tokens, 12);
        assert.equal(dollars(result.costUsd), millionths / 1e6);
        assert.deepEqual(result.facts.tokens, tokens);
      }
      const native = yield* readTurn(
        { ...measured, model: "claude-example", path: "/v1/messages" },
        {},
        prices
      );
      assert.equal(dollars(native.costUsd), 0.000028);
    }).pipe(Effect.provide(layer))
  );
});

test("4xx refusals spend zero, and 5xx or interrupted streams charge bounds without replacing reported tokens", async () => {
  await Effect.runPromise(
    Effect.gen(function* errors() {
      const prices = yield* turnPrices;
      const bound = { model: "standard", input: 20, candidates: 2 };
      for (const status of [400, 401, 429, 499]) {
        const result = yield* readTurn({ ...measured, status }, bound, prices);
        assert.equal(result.tokens, 0);
        assert.equal(dollars(result.costUsd), 0);
        assert.equal(result.facts.usageEstimated, undefined);
      }
      for (const answer of [
        { ...measured, status: 500 },
        { ...measured, outcome: "upstream-failed", streamed: true },
      ] as const) {
        const result = yield* readTurn(answer, bound, prices);
        assert.equal(result.tokens, 40);
        assert.deepEqual(result.facts.tokens, answer.tokens);
        assert.partialDeepStrictEqual(result.facts, {
          usageEstimated: true,
          chargedInput: 20,
          chargedOutput: 20,
          estimatedUsd: 0.00014,
        });
      }
    }).pipe(Effect.provide(layer))
  );
});

const native = {
  candidates: [
    {
      content: { parts: [{ text: "ok" }], role: "model" },
      finishReason: "STOP",
      index: 0,
    },
  ],
  modelVersion: "gemini-example-version",
  usageMetadata: {
    promptTokenCount: 10,
    toolUsePromptTokenCount: 5,
    cachedContentTokenCount: 4,
    candidatesTokenCount: 2,
    thoughtsTokenCount: 3,
    totalTokenCount: 20,
  },
};
const first = {
  modelVersion: native.modelVersion,
  candidates: [
    { content: { parts: [{ text: "o" }], role: "model" }, index: 0 },
  ],
};
const last = {
  usageMetadata: native.usageMetadata,
  candidates: native.candidates,
};
test.each([
  ["generateContent", false, JSON.stringify(native)],
  [
    "streamGenerateContent",
    true,
    `data: ${JSON.stringify(first)}\n\ndata: ${JSON.stringify(last)}\n\n`,
  ],
  ["streamGenerateContent", false, JSON.stringify([first, last])],
  [
    "countTokens",
    false,
    '{"totalTokens":10,"promptTokensDetails":[{"modality":"TEXT","tokenCount":10}]}',
  ],
] as const)(
  "native Gemini %s (SSE %s) accounts for tool, thinking and cached tokens",
  async (operation, streamed, body) => {
    const reader = usageReader(streamed);
    for (const byte of Buffer.from(body)) {
      reader.feed(Buffer.from([byte]));
    }
    const reported = reader.done();
    const path = `/v1beta/models/gemini-example:${operation}`;
    const answer = { ...facts, path, streamed };
    await Effect.runPromise(
      Effect.gen(function* nativeTurn() {
        const prices = yield* turnPrices;
        if (operation === "countTokens") {
          const result = yield* readTurn(answer, { candidates: 1 }, prices);
          assert.equal(result.tokens, 0);
          assert.equal(dollars(result.costUsd), 0);
          return;
        }
        assert.deepEqual(reported, {
          model: native.modelVersion,
          input: 15,
          output: 5,
          cacheRead: 4,
        });
        const { model, ...tokens } = reported;
        assert.ok(model !== undefined);
        const result = yield* readTurn(
          { ...answer, model, tokens },
          { candidates: 1 },
          prices
        );
        assert.equal(result.tokens, 20);
        assert.equal(dollars(result.costUsd), 0.000046);
      }).pipe(Effect.provide(layer))
    );
  }
);

test("only a confirmed unsent generation failure costs zero before headers", async () => {
  await Effect.runPromise(
    Effect.gen(function* beforeAnswer() {
      const { status: _, ...request } = facts;
      const prices = yield* turnPrices;
      const bound = { model: "standard", candidates: 1 };
      for (const outcome of [
        "timed-out",
        "upstream-failed",
        "client-gone",
      ] as const) {
        for (const model of ["standard", "unpriced"]) {
          const result = yield* readTurn(
            { ...request, outcome, upstreamSent: false },
            { ...bound, model },
            prices
          );
          assert.equal(result.tokens, 0);
          assert.equal(dollars(result.costUsd), 0);
          assert.equal(result.facts.usageEstimated, undefined);
        }
      }
      for (const answer of [
        { ...request, outcome: "timed-out", upstreamSent: true },
        { ...request, outcome: "upstream-failed", upstreamSent: true },
        { ...request, outcome: "upstream-failed" },
        { ...measured, outcome: "upstream-failed", upstreamSent: true },
      ] as const) {
        const result = yield* readTurn(answer, bound, prices);
        assert.equal(result.tokens, 110);
        assert.equal(dollars(result.costUsd), 0.00034);
        assert.equal(result.facts.estimateReason, "usage_unreadable");
      }
      const zero = yield* readTurn(
        {
          ...measured,
          outcome: "client-gone",
          streamed: true,
          tokens: { input: 0, output: 2 },
        },
        { ...bound, input: 88 },
        prices
      );
      assert.equal(zero.facts.chargedInput, 88);
    }).pipe(Effect.provide(layer))
  );
});

test("a cancelled stream with reported counts keeps cache rates and adds only the requested reasoning budget", async () => {
  await Effect.runPromise(
    Effect.gen(function* cancel() {
      const prices = yield* turnPrices;
      const input = {
        ...facts,
        model: "claude-example",
        streamed: true,
        path: "/v1/messages",
        outcome: "client-gone",
        tokens: { input: 7, cacheRead: 5, cacheWrite: 2, output: 3 },
      } as const;
      const result = yield* readTurn(
        input,
        { candidates: 1, reasoning: 4 },
        prices
      );
      assert.equal(result.tokens, 21);
      assert.equal(dollars(result.costUsd), 0.000053);
      assert.partialDeepStrictEqual(result.facts, {
        tokens: input.tokens,
        usageEstimated: true,
        estimateReason: "client_cancelled",
        chargedInput: 14,
        chargedOutput: 7,
      });
    }).pipe(Effect.provide(layer))
  );
});
