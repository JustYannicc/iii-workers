import assert from "node:assert/strict";

import { Effect, Layer, Logger, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { memoryState, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { test } from "vitest";

import type { KeyCap } from "../src/cap-settings.ts";
import { capSummary, makeCaps } from "../src/cap-state.ts";
import { settings } from "../src/settings.ts";
import type { TurnFacts } from "../src/turn-contract.ts";

const entry = {
  label: "Example",
  period: "day",
  models: ["gpt-example"],
  endpoints: ["/v1/responses"],
  sha256: "ab".repeat(32),
  timeZone: "America/New_York",
} as const;

const turn: TurnFacts = {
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

const decode = Schema.decodeUnknownSync(settings.schema);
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
const setup = (state: MemoryState = memoryState()) =>
  Layer.mergeAll(
    testLayer({ state }),
    settings.of(decode({})),
    TestClock.layer(),
    Layer.succeed(HttpClient.HttpClient)(catalogue)
  );

const begin = (admit: Effect.Success<typeof makeCaps>, cap: KeyCap) =>
  Effect.gen(function* start() {
    const result = yield* admit(cap);
    assert.ok("finish" in result);
    return result.finish;
  });

test("caps default to none, need one limit and a unique digest, and reject invalid settings without echoing keys", () => {
  assert.deepEqual(decode({}).caps, []);
  const cap = { ...entry, requests: 0 };
  assert.deepEqual(decode({ caps: [cap] }).caps, [cap]);
  for (const caps of [
    [entry],
    [cap, { ...cap, sha256: entry.sha256.toUpperCase() }],
    [{ ...cap, timeZone: "+03:00" }],
    [{ ...cap, period: "week" }],
    [{ ...cap, sha256: "invalid-key" }],
    [{ ...cap, requests: 1.5 }],
    [{ ...cap, tokens: -1 }],
    [{ ...cap, costUsd: Number.POSITIVE_INFINITY }],
  ]) {
    const result = Schema.decodeUnknownResult(settings.schema)({ caps });
    assert.equal(result._tag, "Failure");
    assert.ok(!result.failure.message.toLowerCase().includes(entry.sha256));
    assert.doesNotMatch(result.failure.message, /invalid-key/u);
  }
});

test("a short local day rolls over at midnight and a late turn cannot spend the new day", async () => {
  const cap = { ...entry, requests: 1 };
  await Effect.runPromise(
    Effect.gen(function* rollover() {
      yield* TestClock.setTime(Date.parse("2026-03-08T05:00:00Z"));
      const admit = yield* makeCaps;
      const late = yield* begin(admit, { ...cap, requests: 2 });
      const finish = yield* begin(admit, { ...cap, requests: 2 });
      yield* finish(turn);
      assert.deepEqual(yield* admit(cap), {
        code: "cap_reached",
        retryAfter: 23 * 3600,
        status: 429,
      });
      yield* TestClock.setTime(Date.parse("2026-03-09T03:59:59.950Z"));
      assert.partialDeepStrictEqual(yield* admit(cap), { retryAfter: 1 });
      yield* TestClock.setTime(Date.parse("2026-03-09T04:00:00Z"));
      const afterMidnight = yield* begin(admit, cap);
      yield* late(turn);
      yield* afterMidnight(turn);
      assert.partialDeepStrictEqual(yield* admit(cap), { retryAfter: 86_400 });
      yield* begin(admit, { ...cap, requests: 2 });
    }).pipe(Effect.provide(setup()))
  );
});

test("parallel turns both add up, counting cache reads once and cache creation at list price", async () => {
  await Effect.runPromise(
    Effect.gen(function* totals() {
      const admit = yield* makeCaps;
      const cap = { ...entry, requests: 1 };
      const first = yield* begin(admit, cap);
      assert.partialDeepStrictEqual(yield* admit(cap), { status: 429 });
      const second = yield* begin(admit, { ...cap, requests: 2 });
      assert.partialDeepStrictEqual(yield* admit({ ...cap, requests: 2 }), {
        status: 429,
      });
      yield* Effect.all(
        [
          first(turn),
          second({
            ...turn,
            model: "claude-example",
            path: "/v1/messages",
            tokens: { input: 10, output: 3, cacheRead: 5, cacheWrite: 4 },
          }),
        ],
        { concurrency: "unbounded" }
      );
      // Responses: 20*2 + 4*8 + 10*0.2 = 74. Messages: 10*3 + 3*10 + 5 + 4*5 = 85.
      for (const limit of [
        { tokens: 56 },
        { requests: 2 },
        { costUsd: 0.000159 },
      ]) {
        assert.partialDeepStrictEqual(yield* admit({ ...entry, ...limit }), {
          status: 429,
        });
      }
      yield* begin(admit, {
        ...entry,
        label: "Changed",
        requests: 3,
        tokens: 57,
        costUsd: 0.00016,
      });
    }).pipe(Effect.provide(setup()))
  );
});

test("an unpriced turn closes only cost and partial usage adds a bounded charge across restarts", async () => {
  const state = memoryState();
  const cap = { ...entry, requests: 2 };
  await Effect.runPromise(
    Effect.gen(function* unpriced() {
      const admit = yield* makeCaps;
      const finish = yield* begin(admit, cap);
      yield* finish({ ...turn, model: "unknown" });
      assert.partialDeepStrictEqual(yield* admit({ ...entry, costUsd: 10 }), {
        status: 429,
      });
      const incomplete = yield* begin(admit, { ...cap, tokens: 100 });
      yield* incomplete(
        { ...turn, model: "unknown", tokens: { input: 10 } },
        { input: 18, candidates: 1 }
      );
    }).pipe(Effect.provide(setup(state)))
  );
  await Effect.runPromise(
    Effect.gen(function* restarted() {
      const admit = yield* makeCaps;
      // 34 measured tokens plus 18 request bytes and 8 output tokens from the unpriced model.
      for (const limit of [{ tokens: 60 }, { requests: 2 }, { costUsd: 10 }]) {
        assert.partialDeepStrictEqual(yield* admit({ ...entry, ...limit }), {
          status: 429,
        });
      }
      yield* begin(admit, { ...entry, requests: 3, tokens: 61 });
    }).pipe(Effect.provide(setup(state)))
  );
});

test("a reservation without a saved reading counts once as unknown on restart", async () => {
  const state = memoryState();
  let fail = false;
  const interrupted: MemoryState = (id, payload) => {
    if (fail && id === "state::compare-and-set") {
      throw new Error("state unavailable");
    }
    return state(id, payload);
  };
  const cap = { ...entry, requests: 10 };
  await Effect.runPromise(
    Effect.gen(function* interruptedWrite() {
      const admit = yield* makeCaps;
      const finish = yield* begin(admit, cap);
      fail = true;
      const events: TurnFacts[] = [];
      yield* finish(turn, {}, (facts) => {
        events.push(facts);
      });
      assert.deepEqual(events, [turn]);
      assert.partialDeepStrictEqual(yield* admit(cap), {
        code: "cap_unavailable",
      });
    }).pipe(Effect.provide(setup(interrupted)))
  );
  await Effect.runPromise(
    Effect.gen(function* restarted() {
      const admit = yield* makeCaps;
      const finish = yield* begin(admit, cap);
      yield* finish(turn);
      assert.partialDeepStrictEqual(yield* capSummary(cap), {
        pending: 0,
        measured: { requests: 1, tokens: 34 },
        estimated: {
          requests: 1,
          tokens: null,
          costUsd: null,
          byReason: { usage_unreadable: 1 },
        },
      });
      const again = yield* makeCaps;
      assert.partialDeepStrictEqual(yield* again({ ...cap, requests: 2 }), {
        status: 429,
      });
      assert.partialDeepStrictEqual(yield* again({ ...cap, tokens: 100 }), {
        status: 429,
      });
    }).pipe(Effect.provide(setup(state)))
  );
});

test("a malformed or lost tally cannot reopen a key that reached its cap", async () => {
  const state = memoryState();
  let read: "stored" | "broken" | "missing" = "stored";
  const messages: string[] = [];
  const damaged: MemoryState = (id, payload) => {
    if (id === "state::get" && read !== "stored") {
      return { value: read === "broken" ? "invalid" : null };
    }
    return state(id, payload);
  };
  await Effect.runPromise(
    Effect.gen(function* lostTally() {
      const admit = yield* makeCaps;
      const cap = { ...entry, requests: 1 };
      const finish = yield* begin(admit, cap);
      yield* finish(turn);
      read = "broken";
      assert.partialDeepStrictEqual(yield* admit(cap), { status: 503 });
      read = "missing";
      assert.partialDeepStrictEqual(yield* admit(cap), { status: 503 });
      read = "stored";
      assert.partialDeepStrictEqual(yield* admit(cap), { status: 429 });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          setup(damaged),
          Logger.layer([
            Logger.make(({ message }) => {
              messages.push(JSON.stringify(message));
            }),
          ])
        )
      )
    )
  );
  const failures = messages.filter((message) =>
    message.includes("could not check a cap")
  );
  assert.equal(failures.length, 2);
  for (const message of failures) {
    assert.ok(message.includes(entry.label));
    assert.ok(!message.includes(entry.sha256));
    assert.doesNotMatch(message, /invalid|gateway\.caps/u);
  }
});

test("partial usage charges bounded tokens and USD, and a larger allowance remains usable", async () => {
  await Effect.runPromise(
    Effect.gen(function* estimated() {
      const admit = yield* makeCaps;
      const finish = yield* begin(admit, { ...entry, tokens: 25 });
      yield* finish(
        { ...turn, tokens: { output: 1 } },
        { input: 10, candidates: 1 }
      );
      // 10*2 + 14*8 = 132 millionths.
      assert.partialDeepStrictEqual(yield* admit({ ...entry, tokens: 24 }), {
        status: 429,
      });
      assert.partialDeepStrictEqual(
        yield* admit({ ...entry, costUsd: 0.000132 }),
        { status: 429 }
      );
      yield* begin(admit, { ...entry, tokens: 25, costUsd: 0.000133 });
    }).pipe(Effect.provide(setup()))
  );
});

test.each(["restart", "midnight"])(
  "a vanished tally blocks admission until %s",
  async (reset) => {
    let state = memoryState();
    const cap = { ...entry, requests: 1 };
    await Effect.runPromise(
      Effect.gen(function* vanished() {
        yield* TestClock.setTime(Date.parse("2026-03-09T03:30:00Z"));
        const admit = yield* makeCaps;
        const finish = yield* begin(admit, cap);
        yield* finish(turn);
        state = memoryState();
        assert.partialDeepStrictEqual(yield* admit(cap), { status: 503 });
        if (reset === "midnight") {
          yield* TestClock.adjust("29 minutes");
          assert.partialDeepStrictEqual(yield* admit(cap), { status: 503 });
          yield* TestClock.adjust("1 minute");
        }
        const resumed = reset === "restart" ? yield* makeCaps : admit;
        const settle = yield* begin(resumed, cap);
        yield* settle(turn);
        assert.partialDeepStrictEqual(yield* resumed(cap), { status: 429 });
      }).pipe(Effect.provide(setup((id, payload) => state(id, payload))))
    );
  }
);
