// What Effect's own engine tests (effect-suite.test.ts) expect from @effect/vitest, on node:test,
// and the engine they run against: this one on iii-effect's test layer, cases that differ skipped.
import nodeAssert from "node:assert/strict";
import { describe as nodeDescribe, test } from "node:test";
import { setTimeout as tick } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { Effect, Layer } from "effect";
import type { Scope } from "effect";
import { TestClock, TestConsole } from "effect/testing";
import { WorkflowEngine } from "effect/workflow";
import { memoryState, testLayer } from "iii-effect";
import { stateGet } from "iii-effect/state";

import { layer } from "../../src/index.ts";

// Effect's cases that this engine answers differently by design, each with the reason.
const skipped: Record<string, string> = {
  "layerMemory closes every suspended run scope and wakes its parent when a finalizer dies":
    "a dying finalizer is recorded as Complete(die), so poll succeeds where the in-memory engine's dies",
  "layerMemory defers finalizers of a replay after a defect until completion":
    "with CaptureDefects off a defect completes the execution, as Effect's Cloudflare engine does",
  "layerMemory does not wake a caller from a run that died before a resume":
    "with CaptureDefects off a defect completes the execution, as Effect's Cloudflare engine does",
  "layerMemory preserves interruptUnsafe across a suspended replay":
    "interruptUnsafe of a suspended execution is a safe interrupt here (README: Where it differs)",
  "layerMemory releases empty scopes, superseded instances, and wait sets across suspended replays":
    "each suspended run keeps its own scope until the execution completes (README: Limits)",
  "layerMemory reruns an activity interrupted by replay preemption":
    "the clock's completion is recorded before the replay waits on it, so nothing preempts the activity",
  "layerMemory runs compensations when the engine is shut down":
    "closing the layer leaves runs to the next process and runs no compensation",
};

const TestServices = Layer.mergeAll(TestConsole.layer, TestClock.layer());

type Case = () => Effect.Effect<unknown, unknown, Scope.Scope>;

const run = async (
  name: string,
  body: Case,
  timeout: number,
  clock: boolean
) => {
  await test(name, { skip: skipped[name] ?? false, timeout }, async () => {
    const scoped = Effect.scoped(Effect.suspend(body));
    await Effect.runPromise(
      clock ? scoped.pipe(Effect.provide(TestServices)) : scoped
    );
  });
};

const effect = async (name: string, body: Case, timeout = 10_000) => {
  await run(name, body, timeout, true);
};

/** `it` of @effect/vitest: `effect` with the test clock, `live` with the real one. */
export const it = {
  effect: Object.assign(effect, {
    skipIf:
      (condition: boolean) =>
      async (name: string, body: Case, timeout = 10_000) => {
        if (!condition) {
          await effect(name, body, timeout);
        }
      },
  }),
  live: async (name: string, body: Case, timeout = 10_000) => {
    await run(name, body, timeout, false);
  },
};

export const describe = async (name: string, body: () => void) => {
  await nodeDescribe(name, body);
};

/** The part of chai's `assert` the cases use. */
interface Assert {
  (value: unknown, message?: string): asserts value;
  deepStrictEqual: (
    actual: unknown,
    expected: unknown,
    message?: string
  ) => void;
  isAtLeast: (actual: number, least: number, message?: string) => void;
  isAtMost: (actual: number, most: number, message?: string) => void;
  isDefined: <A>(
    value: A,
    message?: string
  ) => asserts value is Exclude<A, undefined>;
  isFalse: (value: unknown, message?: string) => asserts value is false;
  isTrue: (value: unknown, message?: string) => asserts value is true;
  isUndefined: (value: unknown, message?: string) => asserts value is undefined;
  notStrictEqual: (
    actual: unknown,
    expected: unknown,
    message?: string
  ) => void;
  ok: (value: unknown, message?: string) => asserts value;
  strictEqual: <A>(actual: A, expected: A, message?: string) => void;
}

const ok: (value: unknown, message?: string) => asserts value = (
  value,
  message
) => {
  nodeAssert.ok(Boolean(value), message);
};

export const assert: Assert = Object.assign(ok, {
  deepStrictEqual: (actual: unknown, expected: unknown, message?: string) => {
    nodeAssert.deepStrictEqual(actual, expected, message);
  },
  isAtLeast: (actual: number, least: number, message?: string) => {
    nodeAssert.ok(actual >= least, message ?? `${actual} >= ${least}`);
  },
  isAtMost: (actual: number, most: number, message?: string) => {
    nodeAssert.ok(actual <= most, message ?? `${actual} <= ${most}`);
  },
  isDefined: (value: unknown, message?: string) => {
    nodeAssert.notStrictEqual(value, undefined, message);
  },
  isFalse: (value: unknown, message?: string) => {
    nodeAssert.strictEqual(value, false, message);
  },
  isTrue: (value: unknown, message?: string) => {
    nodeAssert.strictEqual(value, true, message);
  },
  isUndefined: (value: unknown, message?: string) => {
    nodeAssert.strictEqual(value, undefined, message);
  },
  notStrictEqual: (actual: unknown, expected: unknown, message?: string) => {
    nodeAssert.notStrictEqual(actual, expected, message);
  },
  ok,
  strictEqual: (actual: unknown, expected: unknown, message?: string) => {
    nodeAssert.strictEqual(actual, expected, message);
  },
});

/** Collect garbage across a few turns of the event loop, as Effect's test utility does. */
export const collectGarbage = Effect.promise(async () => {
  setFlagsFromString("--expose_gc");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- V8's gc, exposed by the flag above
  const collect = runInNewContext("gc") as () => void;
  setFlagsFromString("--no-expose_gc");
  for (let turn = 0; turn < 8; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- WeakRef targets live until the job ends
    await tick(0);
    collect();
  }
});

/**
 * This engine, fresh for each case, over an in-memory state worker. Its `poll` answers none
 * while the execution has a run row (a run in flight or a wake on its way), as the in-memory
 * engine's does: the cases poll until a run settles, and the stored result of the run before
 * would end their wait early.
 */
export const layerIii = Layer.unwrap(
  Effect.sync(() => {
    const state = memoryState();
    const engine = layer({ flush: false, sweep: false, worker: "test" }).pipe(
      Layer.provideMerge(testLayer({ name: "test", state }))
    );
    const pending = (id: string) => {
      const row = state(stateGet.id, {
        key: `run/${id}`,
        scope: "workflow.test.pending",
      })?.value;
      return row !== null && row !== undefined;
    };
    const settledPoll = Layer.effect(WorkflowEngine.WorkflowEngine)(
      Effect.gen(function* wrapPoll() {
        const inner = yield* WorkflowEngine.WorkflowEngine;
        return WorkflowEngine.WorkflowEngine.of({
          ...inner,
          poll: (workflow, id) =>
            Effect.suspend(() =>
              pending(id) ? Effect.succeedNone : inner.poll(workflow, id)
            ),
        });
      })
    );
    return settledPoll.pipe(Layer.provideMerge(engine));
  })
);
