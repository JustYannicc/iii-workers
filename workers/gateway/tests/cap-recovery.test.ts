import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { memoryState, testLayer, waitFor } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { beforeAll, test } from "vitest";

import { capSummary, makeCaps } from "../src/cap-state.ts";
import { settings } from "../src/settings.ts";
import { identity, key, withDoor } from "./cap-door-fixture.ts";

const cap = { ...identity, requests: 2, tokens: 20 };
const read = async (state: MemoryState) =>
  await Effect.runPromise(
    capSummary(cap).pipe(Effect.provide(testLayer({ state })))
  );
const message = Schema.decodeUnknownSync(
  Schema.Struct({
    functionId: Schema.String,
    payload: Schema.Struct({
      scope: Schema.String,
      key: Schema.String,
      expected: Schema.optional(Schema.Unknown),
      value: Schema.optional(Schema.String),
    }),
  })
);
const row = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      pending: Schema.Array(
        Schema.Struct({ charge: Schema.optionalKey(Schema.Unknown) })
      ),
    })
  )
);

const crash = async (
  state: MemoryState,
  phase: "before pricing" | "before commit" | "after commit"
) => {
  const child = fork(new URL("cap-crash-child.ts", import.meta.url), [], {
    execArgv: [],
    timeout: 12_000,
  });
  const exit = once(child, "exit");
  try {
    const stopped = Promise.withResolvers<undefined>();
    child.on("message", (raw) => {
      const { functionId, payload } = message(raw);
      const pending =
        functionId === "state::compare-and-set"
          ? row(payload.value).pending
          : undefined;
      const stop =
        phase === "before pricing"
          ? pending?.[0]?.charge !== undefined
          : pending?.length === 0;
      const result =
        stop && phase === "before commit"
          ? undefined
          : state(functionId, payload);
      if (stop) {
        stopped.resolve(undefined);
        return;
      }
      assert.ok(result);
      child.send({ value: result.value });
    });
    await Promise.race([stopped.promise, exit]);
    assert.ok(child.kill("SIGKILL"));
    assert.deepEqual(await exit, [null, "SIGKILL"]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exit;
    }
  }
};

const post = async (port: number) => {
  const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
    method: "POST",
    headers: { "x-api-key": key },
    body: '{"model":"private-request-model"}',
  });
  await response.text();
  return response.status;
};
const cases = (["before commit", "after commit"] as const).map((phase) => ({
  phase,
  state: memoryState(),
}));
const unpriced = memoryState();
beforeAll(async () => {
  await Promise.all([
    crash(unpriced, "before pricing"),
    ...cases.map(async ({ state, phase }) => {
      await crash(state, phase);
    }),
  ]);
});

test("a kill before pricing leaves a usable token allowance but closes a cost cap", async () => {
  await withDoor(
    unpriced,
    async (port, _events, reached) => {
      assert.equal(await post(port), 429);
      assert.deepEqual(reached, []);
      assert.partialDeepStrictEqual(await read(unpriced), {
        pending: 0,
        estimated: {
          requests: 1,
          tokens: 9,
          costUsd: null,
          byReason: { unknown_price: 1 },
        },
      });
    },
    [{ ...cap, costUsd: 1 }]
  );
  await withDoor(
    unpriced,
    async (port) => {
      assert.equal(await post(port), 200);
    },
    [cap]
  );
});

test.each(cases)(
  "restart counts a turn once after a hard kill $phase",
  async ({ state, phase }) => {
    const before = await read(state);
    assert.equal(before.pending, phase === "after commit" ? 0 : 1);
    await withDoor(
      state,
      async (port) => {
        await Effect.runPromise(
          waitFor(
            "startup to settle the previous turn",
            Effect.promise(async () => {
              const summary = await read(state);
              return summary.pending === 0;
            })
          )
        );
        assert.partialDeepStrictEqual(await read(state), {
          measured: { requests: 1, tokens: 9, costUsd: 0.000011 },
          estimated: { requests: 0 },
        });
        assert.equal(await post(port), 200);
      },
      [cap],
      (req, res) => {
        req.resume();
        res.end('{"usage":{"input_tokens":3,"output_tokens":1}}');
      }
    );
    const after = await read(state);
    assert.partialDeepStrictEqual(after, {
      pending: 0,
      measured: { requests: 2, tokens: 13, costUsd: 0.000016 },
      estimated: { requests: 0 },
    });
    await withDoor(
      state,
      async (port, _events, reached) => {
        assert.equal(await post(port), 429);
        assert.deepEqual(reached, []);
      },
      [cap]
    );
    assert.deepEqual(await read(state), after);
  }
);

const setup = (state: MemoryState) =>
  Layer.mergeAll(
    testLayer({ state }),
    TestClock.layer(),
    settings.of(Schema.decodeUnknownSync(settings.schema)({ caps: [cap] }))
  );

test("a settings reload never settles this process's in-flight turns", async () => {
  await Effect.runPromise(
    Effect.gen(function* reload() {
      const admit = yield* makeCaps;
      const first = yield* admit(cap);
      assert.ok("finish" in first);
      yield* admit.activate({ ...cap, label: "Renamed" });
      assert.partialDeepStrictEqual(yield* capSummary(cap), {
        pending: 1,
        estimated: { requests: 0 },
      });
      yield* first.finish();
      assert.partialDeepStrictEqual(yield* capSummary(cap), {
        pending: 0,
        estimated: { requests: 0 },
      });
    }).pipe(Effect.provide(setup(memoryState())))
  );
});

test("a lost recovery acknowledgement and a late finish cannot spend the reservation twice", async () => {
  const state = memoryState();
  let lose = false;
  const unreliable: MemoryState = (id, payload) => {
    const result = state(id, payload);
    if (lose && id === "state::compare-and-set") {
      lose = false;
      throw new Error("lost reply");
    }
    return result;
  };
  await Effect.runPromise(
    Effect.gen(function* restart() {
      const requestsOnly = { ...identity, requests: 3 };
      const previous = yield* makeCaps;
      const first = yield* previous(requestsOnly);
      assert.ok("finish" in first);
      const restarted = yield* makeCaps;
      lose = true;
      yield* restarted.activate(requestsOnly);
      const second = yield* restarted(requestsOnly);
      assert.ok("finish" in second);
      yield* first.finish();
      yield* second.finish();
      assert.partialDeepStrictEqual(yield* capSummary(requestsOnly), {
        pending: 0,
        estimated: { requests: 1, tokens: null, costUsd: null },
      });
    }).pipe(Effect.provide(setup(unreliable)))
  );
});

test("a reservation from yesterday cannot consume today's allowance", async () => {
  await Effect.runPromise(
    Effect.gen(function* rollover() {
      const previous = yield* makeCaps;
      yield* previous(cap);
      yield* TestClock.adjust("1 day");
      const restarted = yield* makeCaps;
      yield* restarted.activate(cap);
      const first = yield* restarted(cap);
      assert.ok("finish" in first);
      assert.partialDeepStrictEqual(yield* capSummary(cap), {
        pending: 1,
        estimated: { requests: 0 },
      });
    }).pipe(Effect.provide(setup(memoryState())))
  );
});
