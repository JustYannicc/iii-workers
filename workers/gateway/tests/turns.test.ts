import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer, waitFor } from "iii-effect";

import { turn } from "../src/turn-contract.ts";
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
  websocket: false,
  ...over,
});

await test("each turn is one wide event, and a conversation adds up its turns into one more", async () => {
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
