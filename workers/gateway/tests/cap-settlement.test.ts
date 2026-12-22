import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { test } from "vitest";

import { capSummary, makeCaps } from "../src/cap-state.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { begin, entry, setup, turn } from "./cap-state-fixture.ts";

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

const failWrite = (write: number, landed = false) => {
  const state = memoryState();
  let remaining = write;
  const unreliable: MemoryState = (id, payload) => {
    if (id !== "state::compare-and-set") {
      return state(id, payload);
    }
    remaining -= 1;
    if (remaining === 0) {
      if (landed) {
        state(id, payload);
      }
      throw new Error("state interrupted");
    }
    return state(id, payload);
  };
  return setup(unreliable);
};

test.each([
  { write: 1, landed: false },
  { write: 2, landed: false },
  { write: 3, landed: false },
  { write: 3, landed: true },
])(
  "a transient failure at write $write (landed: $landed) keeps the charge once without restarting",
  async ({ write, landed }) => {
    const cap = { ...entry, requests: 2, tokens: 35, costUsd: 0.000075 };
    await Effect.runPromise(
      Effect.gen(function* recover() {
        const admit = yield* makeCaps;
        const finish = yield* begin(admit, cap);
        yield* finish(turn);
        const release = yield* begin(admit, cap);
        yield* release();
        assert.partialDeepStrictEqual(yield* capSummary(cap), {
          pending: 0,
          measured: { requests: 1, tokens: 34, costUsd: 0.000074 },
          estimated: { requests: 0 },
        });
        assert.partialDeepStrictEqual(yield* admit({ ...cap, tokens: 34 }), {
          status: 429,
        });
      }).pipe(Effect.provide(failWrite(1 + write, landed)))
    );
  }
);

test("a failed preliminary write preserves the estimate on the turn event", async () => {
  await Effect.runPromise(
    Effect.gen(function* timeout() {
      const admit = yield* makeCaps;
      const finish = yield* begin(admit, { ...entry, requests: 2 });
      const events: TurnFacts[] = [];
      yield* finish(
        { ...turn, outcome: "timed-out" },
        { input: 10, candidates: 1 },
        (facts) => {
          events.push(facts);
        }
      );
      assert.equal(events.length, 1);
      assert.partialDeepStrictEqual(events[0], {
        usageEstimated: true,
        estimateReason: "usage_unreadable",
        chargedInput: 10,
        chargedOutput: 14,
        estimatedUsd: 0.000132,
      });
    }).pipe(Effect.provide(failWrite(2)))
  );
});

test("a late admission recovers the saved charge without taking another active turn", async () => {
  const cap = { ...entry, requests: 3 };
  await Effect.runPromise(
    Effect.gen(function* late() {
      const admit = yield* makeCaps;
      const first = yield* begin(admit, cap);
      const live = yield* begin(admit, cap);
      yield* first(turn);
      yield* TestClock.adjust("70 minutes");
      const release = yield* begin(admit, cap);
      assert.partialDeepStrictEqual(yield* capSummary(cap), {
        pending: 2,
        measured: { requests: 1, tokens: 34 },
        estimated: { requests: 0 },
      });
      yield* live(turn);
      yield* release();
      assert.partialDeepStrictEqual(yield* capSummary(cap), {
        pending: 0,
        measured: { requests: 2, tokens: 68 },
        estimated: { requests: 0 },
      });
    }).pipe(Effect.provide(failWrite(5)))
  );
});

const allowance = { ...entry, requests: 2, tokens: 35, costUsd: 0.000075 };

test.each(["admission", "release"])(
  "a failed %s never charges an unsent request in the same process",
  async (stage) => {
    await Effect.runPromise(
      Effect.gen(function* unsent() {
        const admit = yield* makeCaps;
        if (stage === "admission") {
          assert.partialDeepStrictEqual(yield* admit(allowance), {
            status: 503,
          });
        } else {
          const cancel = yield* begin(admit, allowance);
          yield* cancel();
        }
        const finish = yield* begin(admit, allowance);
        yield* finish(turn);
        assert.partialDeepStrictEqual(yield* capSummary(allowance), {
          pending: 0,
          measured: { requests: 1, tokens: 34, costUsd: 0.000074 },
          estimated: { requests: 0 },
        });
      }).pipe(
        Effect.provide(
          stage === "admission" ? failWrite(1, true) : failWrite(2)
        )
      )
    );
  }
);

test.each([1, 2])(
  "the known charge survives an outage from settlement write %i through recovery",
  async (start) => {
    const state = memoryState();
    let writes = 0;
    let recovered = false;
    const unavailable: MemoryState = (id, payload) => {
      if (id === "state::compare-and-set") {
        writes += 1;
        if (!recovered && writes > start) {
          throw new Error("state unavailable");
        }
      }
      return state(id, payload);
    };
    await Effect.runPromise(
      Effect.gen(function* outage() {
        const admit = yield* makeCaps;
        const finish = yield* begin(admit, allowance);
        yield* finish(turn);
        assert.partialDeepStrictEqual(yield* admit(allowance), { status: 503 });
        recovered = true;
        const cancel = yield* begin(admit, allowance);
        yield* cancel();
        assert.partialDeepStrictEqual(yield* capSummary(allowance), {
          pending: 0,
          measured: { requests: 1, tokens: 34, costUsd: 0.000074 },
          estimated: { requests: 0 },
        });
      }).pipe(Effect.provide(setup(unavailable)))
    );
  }
);
