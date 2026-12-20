import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { call, memoryState, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { capsList } from "../src/cap-contract.ts";
import { capsListLive } from "../src/cap-list.ts";
import { makeCaps } from "../src/cap-state.ts";
import { Tally } from "../src/cap-tally.ts";
import { settings } from "../src/settings.ts";
import type { TurnFacts } from "../src/turn-contract.ts";

const cap = {
  label: "Test",
  sha256: "ab".repeat(32),
  period: "day",
  models: ["example"],
  endpoints: ["/v1/responses"],
  timeZone: "UTC",
  tokens: 34,
  costUsd: 0.000048,
} as const;
const other = { ...cap, label: "Second", sha256: "ef".repeat(32) };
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
const model = {
  limit: { context: 400, output: 10 },
  cost: { input: 1, output: 2 },
};
const makeLayer = (state = memoryState()) =>
  serve(capsListLive).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        TestClock.layer(),
        settings.of(
          Schema.decodeUnknownSync(settings.schema)({ caps: [cap, other] })
        ),
        Layer.succeed(HttpClient.HttpClient)(
          HttpClient.make((req) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                req,
                Response.json({ vendor: { models: { example: model } } })
              )
            )
          )
        ),
        testLayer({ state })
      )
    )
  );
test("the cap list has separate measured and estimated charges, the combined limit, reset and no digests across restart", async () => {
  const state = memoryState();
  await Effect.runPromise(
    Effect.gen(function* spend() {
      const admit = yield* makeCaps;
      const first = yield* admit(cap);
      assert.ok("finish" in first);
      yield* first.finish({ ...facts, tokens: { input: 10, output: 4 } });
      const second = yield* admit(cap);
      assert.ok("finish" in second);
      yield* second.finish(facts, { input: 10, candidates: 1 });
      assert.partialDeepStrictEqual(yield* admit(cap), { status: 429 });
      assert.partialDeepStrictEqual(yield* admit({ ...cap, tokens: 35 }), {
        status: 429,
      });
      const third = yield* admit(other);
      assert.ok("finish" in third);
      yield* third.finish({
        ...facts,
        model: "unpriced",
        tokens: { input: 1, output: 1 },
      });
    }).pipe(Effect.provide(makeLayer(state)))
  );
  await Effect.runPromise(
    Effect.gen(function* list() {
      const result = yield* call(capsList, {});
      assert.equal(result.caps.length, 2);
      assert.partialDeepStrictEqual(result.caps[0], {
        label: "Test",
        period: "day",
        timeZone: "UTC",
        limits: { tokens: 34, costUsd: 0.000048 },
        resetsAt: "1970-01-02T00:00:00.000Z",
        pending: 0,
        exhausted: true,
        measured: { requests: 1, tokens: 14, costUsd: 0.000018 },
        estimated: {
          requests: 1,
          tokens: 20,
          costUsd: 0.00003,
          byReason: { usage_unreadable: 1 },
        },
      });
      assert.partialDeepStrictEqual(result.caps[1], {
        label: "Second",
        estimated: {
          requests: 1,
          tokens: 2,
          costUsd: null,
          byReason: { unknown_price: 1 },
        },
        exhausted: true,
      });
      for (const value of [cap.sha256, other.sha256, "sha256"]) {
        assert.ok(!JSON.stringify(result).includes(value));
      }
      yield* TestClock.adjust("1 day");
      const next = yield* call(capsList, {});
      assert.partialDeepStrictEqual(next.caps[0], {
        measured: { requests: 0 },
        estimated: { requests: 0 },
        exhausted: false,
      });
    }).pipe(Effect.provide(makeLayer(state)))
  );
});

test("the cap list returns a typed failure rather than inventing a zero tally", async () => {
  const result = await Effect.runPromise(
    call(capsList, {}).pipe(
      Effect.flip,
      Effect.provide(
        makeLayer((id) => {
          if (id === "state::get") {
            throw new Error("unavailable");
          }
        })
      )
    )
  );
  assert.equal(result._tag, "CapReadFailure");
  assert.ok(!JSON.stringify(result).includes(cap.sha256));
});

test("tallies saved before client cancellation charges keep their totals and start the new counter at zero", () => {
  const amounts = { requests: 1, tokens: 18, costUsd: "0.001" };
  const previous = Schema.decodeUnknownSync(Tally)({
    measured: amounts,
    estimated: amounts,
    byReason: {
      unknown_limits: 0,
      unknown_model: 0,
      unknown_price: 0,
      usage_unreadable: 1,
    },
  });
  assert.equal(previous.estimated.tokens, 18);
  assert.equal(previous.byReason.client_cancelled, 0);
  assert.equal(previous.byReason.usage_unreadable, 1);
});

test("a client cancellation survives restart with its own reason and the actual charge", async () => {
  const state = memoryState();
  await Effect.runPromise(
    Effect.gen(function* cancel() {
      const admit = yield* makeCaps;
      const slot = yield* admit(cap);
      assert.ok("finish" in slot);
      yield* slot.finish(
        {
          ...facts,
          streamed: true,
          outcome: "client-gone",
          tokens: { input: 2 },
        },
        { candidates: 1, streamedOutput: 3, reasoning: 1 }
      );
    }).pipe(Effect.provide(makeLayer(state)))
  );
  const list = await Effect.runPromise(
    call(capsList, {}).pipe(Effect.provide(makeLayer(state)))
  );
  assert.partialDeepStrictEqual(list.caps[0], {
    estimated: {
      requests: 1,
      tokens: 6,
      costUsd: 0.00001,
      byReason: { client_cancelled: 1 },
    },
    exhausted: false,
  });
});
