import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { memoryState, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";

import type { KeyCap } from "../src/cap-settings.ts";
import type { makeCaps } from "../src/cap-state.ts";
import { settings } from "../src/settings.ts";
import type { TurnFacts } from "../src/turn-contract.ts";

export const entry = {
  label: "Example",
  period: "day",
  models: ["gpt-example"],
  endpoints: ["/v1/responses"],
  sha256: "ab".repeat(32),
  timeZone: "America/New_York",
} as const;

export const turn: TurnFacts = {
  client: "test",
  conversation: "example",
  durationMs: 1,
  instance: "main",
  method: "POST",
  model: "gpt-example",
  outcome: "completed",
  path: "/v1/responses",
  streamed: false,
  tokens: { input: 30, output: 4, cacheRead: 10 },
  websocket: false,
};

export const decode = Schema.decodeUnknownSync(settings.schema);
const catalogue = HttpClient.make((req) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      req,
      Response.json({
        openai: {
          models: {
            "gpt-example": {
              cost: { input: 2, output: 8, cache_read: 0.2 },
              limit: { context: 100, output: 14 },
            },
            unknown: { limit: { context: 100, output: 8 } },
          },
        },
        anthropic: {
          models: {
            "claude-example": {
              cost: { input: 3, output: 10, cache_read: 1, cache_write: 5 },
            },
          },
        },
      })
    )
  )
);
export const setup = (state: MemoryState = memoryState()) =>
  Layer.mergeAll(
    testLayer({ state }),
    settings.of(decode({})),
    TestClock.layer(),
    Layer.succeed(HttpClient.HttpClient)(catalogue)
  );

export const begin = (admit: Effect.Success<typeof makeCaps>, cap: KeyCap) =>
  Effect.gen(function* start() {
    const result = yield* admit(cap);
    assert.ok("finish" in result);
    return result.finish;
  });
