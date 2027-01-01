import assert from "node:assert/strict";

import { Deferred, Effect, Layer, Ref } from "effect";
import { KeyValueStore } from "effect/persistence";
import { call, CallFailed, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { store } from "../src/classes.ts";
import { preCall } from "../src/contracts.ts";
import type { Choice, Registry } from "../src/decide.ts";
import { preCallLive } from "../src/guard.ts";
import { admit, countIn, RATE_PREFIX, windowsOf } from "../src/rates.ts";
import type { RateLimit } from "../src/rates.ts";
import {
  DEFAULT_DENY,
  DEFAULT_RATE_LIMITS,
  settings,
} from "../src/settings.ts";

const at = (iso: string) => new Date(iso);
const NOON = "2026-12-15T12:00:10.000Z";

/** Runs `effect` on the guard's state scope, on `state` when given (a second run is a restart). */
const onState = async <A, E>(
  effect: Effect.Effect<A, E, KeyValueStore.KeyValueStore | IIIWorker>,
  state: MemoryState = memoryState()
) =>
  await Effect.runPromise(
    effect.pipe(
      Effect.provide(
        store.pipe(
          Layer.provideMerge(testLayer({ name: manifest.name, state }))
        )
      )
    )
  );

const calls = (limits: readonly RateLimit[], n: number, now: Date) =>
  Effect.forEach(Array.from({ length: n }), () =>
    admit(limits, "judge::evaluate", "default", now)
  );

test("windows are the UTC minute and day; a count from another window reads as zero", () => {
  assert.deepEqual(windowsOf(at(NOON)), {
    day: "2026-12-15",
    minute: "2026-12-15T12:00",
  });
  assert.equal(countIn("2026-12-15T12:00 3", "2026-12-15T12:00"), 3);
  assert.equal(countIn("2026-12-15T11:59 3", "2026-12-15T12:00"), 0);
  assert.equal(countIn(undefined, "2026-12-15T12:00"), 0);
  assert.equal(countIn("garbage", "2026-12-15T12:00"), 0);
});

test("a minute's limit admits that many calls, refuses the next saying when it resets, and a new minute admits again", async () => {
  const limits = [{ functions: "judge::*", perMinute: 2 }];
  const { first, later } = await onState(
    Effect.gen(function* minute() {
      return {
        first: yield* calls(limits, 3, at(NOON)),
        later: yield* calls(limits, 1, at("2026-12-15T12:01:00.000Z")),
      };
    })
  );
  assert.deepEqual(first.slice(0, 2), [undefined, undefined]);
  assert.match(
    first[2] ?? "",
    /judge::evaluate reached its limit of 2 calls a minute for agents \(agent-guard rateLimits: judge::\*\); it resets at the start of the next minute\./u
  );
  assert.deepEqual(later, [undefined]);
});

test("a day's limit refuses past it saying it resets at midnight UTC, and gives back the minute it counted", async () => {
  const limits = [{ functions: "judge::evaluate", perDay: 2, perMinute: 5 }];
  const { answers, minute } = await onState(
    Effect.gen(function* day() {
      const counted = yield* calls(limits, 3, at(NOON));
      const kv = yield* KeyValueStore.KeyValueStore;
      return {
        answers: counted,
        minute: yield* kv.get(`${RATE_PREFIX}minute/judge::evaluate`),
      };
    })
  );
  assert.match(
    answers[2] ?? "",
    /limit of 2 calls a day .* resets at 00:00 UTC\./u
  );
  assert.equal(minute, "2026-12-15T12:00 2", "the refused call is not counted");
});

test("the day's count is kept across a restart of the guard", async () => {
  const state = memoryState();
  const limits = [{ functions: "judge::evaluate", perDay: 2 }];
  await onState(calls(limits, 2, at(NOON)), state);
  const afterRestart = await onState(
    calls(limits, 1, at("2026-12-15T18:00:00.000Z")),
    state
  );
  assert.match(afterRestart[0] ?? "", /limit of 2 calls a day/u);
});

test("a function no limit names is not counted", async () => {
  const { answer, keys } = await onState(
    Effect.gen(function* unlimited() {
      const unlimitedAnswer = yield* admit(
        [{ functions: "judge::evaluate", perDay: 1 }],
        "web::fetch",
        "default",
        at(NOON)
      );
      const kv = yield* KeyValueStore.KeyValueStore;
      return { answer: unlimitedAnswer, keys: yield* kv.keys };
    })
  );
  assert.equal(answer, undefined);
  assert.deepEqual(keys, []);
});

test("the default limits judge::evaluate, and only it", () => {
  assert.deepEqual(DEFAULT_RATE_LIMITS, [
    { functions: "judge::evaluate", perDay: 500, perMinute: 20 },
  ]);
});

// --- Through the hook ---------------------------------------------------------------------------

const NONE_HELD = { caller: "harness", calls: [] } as const;

const hookRun = async (
  rateLimits: readonly {
    readonly functions: string;
    readonly perMinute?: number;
    readonly perDay?: number;
  }[],
  functionIds: readonly string[],
  failState: boolean,
  /** Who asks, and which of the calls are a held one's second look. */
  again: {
    readonly caller: string;
    readonly calls: readonly number[];
  } = NONE_HELD
) => {
  const registry = Ref.makeUnsafe<Registry | undefined>(undefined);
  const classes = Ref.makeUnsafe<ReadonlyMap<string, Choice>>(new Map());
  const worker = serve(preCallLive(registry, classes)).pipe(
    Layer.provide(
      settings.of({
        changesNeedGate: false,
        ownSessionReads: [],
        asks: [],
        deny: DEFAULT_DENY,
        mode: "list",
        rateLimits,
        readOnlyOnly: [],
        reads: [],
        reviewedWorkers: [],
        unlimitedHarnesses: [],
        limitedNever: [],
        limitedToTurns: [],
        personAnyHarness: [],
        personChats: [],
        personHarnesses: [],
        personTurns: [],
        trustedMcpServers: [],
      })
    ),
    Layer.provide(store),
    Layer.provideMerge(
      testLayer({
        intercept: (sent, proceed) =>
          failState && sent.functionId.startsWith("state::")
            ? Effect.fail(
                new CallFailed({
                  code: "TIMEOUT",
                  functionId: sent.functionId,
                  message: "the state worker did not answer",
                })
              )
            : proceed,
        caller: { worker: again.caller },
        name: manifest.name,
      })
    )
  );
  return await Effect.runPromise(
    Effect.all(
      functionIds.map((function_id, index) =>
        call(preCall, {
          call: { function_id, namespace: "default" },
          session_id: "s-1",
          ...(again.calls.includes(index) && {
            resume_after: "approval::gate",
          }),
        })
      )
    ).pipe(Effect.provide(worker))
  );
};

test("through the hook: past its limit an agent's call is refused, and other functions go on", async () => {
  const answers = await hookRun(
    [{ functions: "judge::evaluate", perDay: 1 }],
    ["judge::evaluate", "judge::evaluate", "web::fetch"],
    false
  );
  assert.deepEqual(answers[0], { decision: "continue" });
  assert.equal(answers[1]?.decision, "deny");
  assert.match(answers[1]?.reason ?? "", /limit of 1 calls a day/u);
  assert.deepEqual(answers[2], { decision: "continue" });
});

test("through the hook: a held call's second look isn't counted again, and only the harness has one", async () => {
  const limits = [{ functions: "judge::evaluate", perDay: 1 }];
  const twice = ["judge::evaluate", "judge::evaluate"];
  const held = await hookRun(limits, twice, false, {
    calls: [1],
    caller: "harness",
  });
  assert.deepEqual(held, [{ decision: "continue" }, { decision: "continue" }]);
  // It took nothing: the one call the limit allows is still there.
  const first = await hookRun(limits, twice, false, {
    calls: [0],
    caller: "harness",
  });
  assert.deepEqual(first, [{ decision: "continue" }, { decision: "continue" }]);
  const other = await hookRun(limits, twice, false, {
    calls: [1],
    caller: "mcp-server",
  });
  assert.equal(other[1]?.decision, "deny");
});

test("through the hook: when the count cannot be read the limited call is refused, an unlimited one goes on", async () => {
  const answers = await hookRun(
    [{ functions: "judge::evaluate", perDay: 100 }],
    ["judge::evaluate", "web::fetch"],
    true
  );
  assert.equal(answers[0]?.decision, "deny");
  assert.match(
    answers[0]?.reason ?? "",
    /could not read how often agents called it/u
  );
  assert.deepEqual(answers[1], { decision: "continue" });
});

test("a burst of first calls at once counts against the limit: only as many as it allows go on", async () => {
  const burst = 10;
  const limit = 3;
  // Every first read of the counter finds it absent and is answered only once all ten have read:
  // the race a plain set would lose, letting every one of them through.
  const arrived = await Effect.runPromise(Deferred.make<boolean>());
  let reads = 0;
  const answers = await Effect.runPromise(
    Effect.all(
      Array.from({ length: burst }, () =>
        admit(
          [{ functions: "judge::evaluate", perMinute: limit }],
          "judge::evaluate",
          "default",
          at(NOON)
        )
      ),
      { concurrency: "unbounded" }
    ).pipe(
      Effect.provide(
        store.pipe(
          Layer.provideMerge(
            testLayer({
              // The read is made, and its answer held until all ten have read.
              intercept: (sent, proceed) =>
                sent.functionId !== "state::get" || reads >= burst
                  ? proceed
                  : proceed.pipe(
                      Effect.tap(() => {
                        reads += 1;
                        return reads === burst
                          ? Deferred.succeed(arrived, true)
                          : Deferred.await(arrived);
                      })
                    ),
              name: manifest.name,
            })
          )
        )
      )
    )
  );
  const admitted = answers.filter((answer) => answer === undefined).length;
  assert.equal(admitted, limit, JSON.stringify(answers));
  assert.equal(
    answers.filter(
      (answer) => answer !== undefined && answer.includes("calls a minute")
    ).length,
    burst - limit
  );
});
