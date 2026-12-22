import assert from "node:assert/strict";

import { Effect, Layer, Schema, Tracer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { Turn, turn } from "../src/turn-contract.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { conversation, turnLive } from "../src/turns.ts";

const facts = (over: Partial<TurnFacts> = {}): TurnFacts => ({
  client: "key-abcdef",
  conversation: "thread-0123456789abcdef",
  durationMs: 900,
  instance: "main",
  method: "POST",
  model: "claude-haiku-5-5",
  outcome: "completed",
  path: "/v1/messages",
  streamed: true,
  tokens: { input: 10, output: 4 },
  tool: "test-tool/1.0",
  transport: "http",
  websocket: false,
  ...over,
});

test("each turn is one wide event, and a conversation adds up its turns into one more", async () => {
  const events: WideEvent[] = [];
  const worker = serve(turnLive).pipe(
    Layer.provideMerge(conversation.layer),
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  await Effect.runPromise(
    Effect.gen(function* twoTurns() {
      yield* call(turn, facts());
      yield* call(
        turn,
        facts({ outcome: "client-gone", tokens: { input: 6, output: 1 } })
      );
      yield* conversation.close("thread-0123456789abcdef", {});
      yield* waitFor("the conversation's event", () =>
        events.some((event) => event.action === "conversation")
      );
    }).pipe(Effect.scoped, Effect.provide(worker))
  );
  const turns = events.filter((event) => event.action === "gateway::turn");
  assert.equal(turns.length, 2);
  assert.partialDeepStrictEqual(turns[0], {
    gateway: { turn: { model: "claude-haiku-5-5" } },
  });
  const whole = events.find((event) => event.action === "conversation");
  assert.deepEqual(whole?.usage, {
    cacheRead: 0,
    cacheWrite: 0,
    durationMs: 1800,
    failed: 1,
    input: 16,
    output: 5,
    turns: 2,
  });
});

test("a charged estimate explains its reason and amounts on the turn and its span", async () => {
  const spans: Tracer.Span[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = Tracer.nativeTracer.span(options);
      spans.push(span);
      return span;
    },
  });
  const events: WideEvent[] = [];
  const estimate = {
    usageEstimated: true,
    estimateReason: "usage_unreadable",
    chargedInput: 10,
    chargedOutput: 4,
    estimatedUsd: 0.00015,
    pricesStale: true,
    pricesSince: "2026-01-01T00:00:00.000Z",
  } as const;
  const worker = serve(turnLive).pipe(
    Layer.provideMerge(conversation.layer),
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  await Effect.runPromise(
    Effect.gen(function* record() {
      const {
        model: _model,
        tokens: _tokens,
        ...withoutModel
      } = facts(estimate);
      yield* call(turn, withoutModel);
      yield* call(turn, facts());
      yield* conversation.close("thread-0123456789abcdef", {});
      yield* waitFor("the conversation's event", () =>
        events.some((event) => event.action === "conversation")
      );
    }).pipe(Effect.scoped, Effect.provide(worker), Effect.withTracer(tracer))
  );
  const span = spans.find(
    (item) => item.attributes.get("usageEstimated") === true
  );
  assert.ok(span);
  assert.partialDeepStrictEqual(Object.fromEntries(span.attributes), estimate);
  assert.partialDeepStrictEqual(
    events.find((event) => event.action === "gateway::turn"),
    { gateway: { turn: estimate } }
  );
  assert.partialDeepStrictEqual(
    events.find((event) => event.action === "conversation"),
    { usage: { turns: 1 }, estimatedUsage: { turns: 1, input: 10, output: 4 } }
  );
});

test("raw model upgrades retain their own event but add no socket duration to conversation usage", async () => {
  const events: WideEvent[] = [];
  const worker = serve(turnLive).pipe(
    Layer.provideMerge(conversation.layer),
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const { model: _model, tokens: _tokens, ...base } = facts();
  const socket = {
    ...base,
    method: "GET",
    path: "/v1/models",
    status: 101,
    websocket: true,
    transport: "websocket",
  } as const;
  await Effect.runPromise(
    Effect.gen(function* rawAndResponse() {
      yield* call(turn, { ...socket, durationMs: 60_000 });
      yield* call(turn, {
        ...socket,
        path: "/v1/responses",
        responseKey: "0".repeat(32),
        tokens: { total: 7 },
        durationMs: 31,
        requestAttribution: "unknown",
      });
      yield* conversation.close(socket.conversation, {});
      yield* waitFor("conversation usage", () =>
        events.some((event) => event.action === "conversation")
      );
    }).pipe(Effect.scoped, Effect.provide(worker))
  );
  assert.equal(
    events.filter((event) => event.action === "gateway::turn").length,
    2
  );
  assert.deepEqual(
    events.find((event) => event.action === "conversation")?.usage,
    { durationMs: 31, turns: 1, failed: 0, total: 7 }
  );
});

test("a stored record from before transport labels remains readable", () => {
  const { transport: _transport, ...legacy } = facts();
  assert.deepEqual(Schema.decodeUnknownSync(Turn)(legacy), legacy);
});
