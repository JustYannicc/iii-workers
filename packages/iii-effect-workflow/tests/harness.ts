// A workflow worker without an engine: the engine layer on iii-effect's test layer, built in a
// scope a test closes to play a process that dies. Two boots over one memoryState() are a restart.
import { setTimeout as sleep } from "node:timers/promises";

import { Effect, Exit, Layer, Predicate, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import type { WorkflowEngine } from "effect/workflow";
import { call, testLayer, waitFor } from "iii-effect";
import type {
  CallFailed,
  IIIWorker,
  MemoryState,
  TestLayerOptions,
} from "iii-effect";
import { stateGet, stateKeys } from "iii-effect/state";

import { layer, scopes, sweepFunction } from "../src/index.ts";
import type { History, Options } from "../src/index.ts";

export const WORKER = "test";
export const { attention, execution } = scopes({ worker: WORKER });
export const sweepId = sweepFunction(WORKER).id;

/** How many times each named piece of workflow code ran, across every "process". */
export const ran = new Map<string, number>();
export const bump = (name: string) =>
  Effect.sync(() => {
    ran.set(name, (ran.get(name) ?? 0) + 1);
  });
export const count = (name: string) => ran.get(name) ?? 0;

/** One state call as a stand-in saw it: `fn` is the id after `state::`. */
export interface StateCall {
  readonly fn: string;
  readonly key: string;
  readonly scope: string;
}

const text = (payload: unknown, name: string) =>
  Predicate.hasProperty(payload, name) && typeof payload[name] === "string"
    ? payload[name]
    : "";

/**
 * iii's state worker over `real`, with `before` asked ahead of every `state::*` call: true
 * answers it from `real`, false passes it on, which is `function_not_found` (a state worker
 * restarting) unless the test serves a stand-in for that function.
 */
export const stateWith =
  (real: MemoryState, before: (seen: StateCall) => boolean): MemoryState =>
  (functionId, payload) => {
    if (!functionId.startsWith("state::")) {
      return real(functionId, payload);
    }
    const seen = {
      fn: functionId.slice("state::".length),
      key: text(payload, "key"),
      scope: text(payload, "scope"),
    };
    return before(seen) ? real(functionId, payload) : undefined;
  };

const Keys = Schema.Struct({ keys: Schema.Array(Schema.String) });

/** The keys of a scope, read straight from the in-memory state worker. */
export const keysIn = (state: MemoryState, scope: string): string[] => [
  ...Schema.decodeUnknownSync(Keys)(state(stateKeys.id, { scope })?.value).keys,
];

/** The stored record at a key, or undefined. */
export const recordAt = (state: MemoryState, scope: string, key: string) => {
  const value = state(stateGet.id, { key, scope })?.value;
  return value === null ? undefined : value;
};

type Intercept = NonNullable<TestLayerOptions["intercept"]>;

// `TEST_STATE_DELAY_MS=<n>` makes every call a test layer sends wait a random real 0 to n ms
// first, so the engine's writes land in more orders than an idle machine shows.
const delayMs = Number(process.env.TEST_STATE_DELAY_MS ?? 0);

/**
 * `intercept` (or none) with the slow-call delay around its `proceed`: the test's intercept sees
 * the call first and decides; only the call itself is slowed. Every test layer goes through it.
 */
export const slowCalls = (intercept?: Intercept): Intercept | undefined => {
  if (!(delayMs > 0)) {
    return intercept;
  }
  const slowed = (proceed: Effect.Effect<unknown, CallFailed>) =>
    Effect.promise(async () => {
      await sleep(Math.random() * delayMs);
    }).pipe(Effect.andThen(proceed));
  return (made, proceed) =>
    intercept === undefined
      ? slowed(proceed)
      : intercept(made, slowed(proceed));
};

/** A built worker: run effects in it, call its sweep, then close it as a process would die. */
export interface Process<R> {
  readonly run: <A, E>(effect: Effect.Effect<A, E, R>) => Promise<A>;
  readonly sweep: () => Promise<{
    clocks: number;
    parents: number;
    runs: number;
    stuck: number;
  }>;
  readonly close: () => Promise<void>;
}

/**
 * Start a "process": `workflows` on an engine over `state`, with stand-ins served beside it and
 * the engine options a test needs. `flush` is off unless a test asks for the layer's defaults.
 * `intercept` runs around every call the worker sends, as `testLayer` documents.
 */
export const boot = async <W>(
  workflows: Layer.Layer<W, never, WorkflowEngine.WorkflowEngine | IIIWorker>,
  options: {
    readonly state: MemoryState;
    readonly standIns?: Layer.Layer<never, never, IIIWorker>;
    readonly engine?: Partial<Options>;
    readonly defaults?: boolean;
    readonly intercept?: TestLayerOptions["intercept"];
    /**
     * Run the process on Effect's `TestClock`, which starts at 0 and moves only when the test
     * says (`run(TestClock.setTime(…))`): its sweeps, deadlines and timers read that clock.
     */
    readonly testClock?: boolean;
  }
): Promise<
  Process<W | WorkflowEngine.WorkflowEngine | History | IIIWorker>
> => {
  const intercept = slowCalls(options.intercept);
  const base = testLayer({
    name: WORKER,
    state: options.state,
    ...(intercept === undefined ? {} : { intercept }),
  });
  const worker =
    options.standIns === undefined
      ? base
      : options.standIns.pipe(Layer.provideMerge(base));
  const engine = layer({
    ...(options.defaults === true ? {} : { flush: false }),
    worker: WORKER,
    ...options.engine,
  }).pipe(Layer.provideMerge(worker));
  const app = workflows.pipe(
    Layer.provideMerge(engine),
    // A test that leaves the clock alone for a while is not a mistake here: no warning.
    Layer.provideMerge(
      options.testClock === true
        ? TestClock.layer({ warningDelay: "1 hour" })
        : Layer.empty
    )
  );
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(app, scope));
  const run = async <A, E>(
    effect: Effect.Effect<
      A,
      E,
      W | WorkflowEngine.WorkflowEngine | History | IIIWorker
    >
  ) => await Effect.runPromise(effect.pipe(Effect.provideContext(context)));
  return {
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    },
    run,
    sweep: async () => await run(call(sweepFunction(WORKER), {})),
  };
};

// Long enough that only a hang reaches it; a wait returns as soon as its condition holds.
const BOUND_MS = 30_000;

/** iii-effect's `waitFor` for tests written with promises: until `check` holds, showing `seen`. */
export const until = async (
  what: string,
  check: () => boolean,
  seen?: () => unknown
): Promise<void> => {
  await Effect.runPromise(
    waitFor(what, check, seen === undefined ? {} : { seen })
  );
};

/** `promise`, or a failure naming `what` if it has not settled in 30 seconds: a hang. */
export const bounded = async <A>(what: string, promise: Promise<A>) => {
  const timer = Promise.withResolvers<never>();
  const handle = setTimeout(() => {
    timer.reject(new Error(`${what} did not finish in 30 seconds`));
  }, BOUND_MS);
  try {
    return await Promise.race([promise, timer.promise]);
  } finally {
    clearTimeout(handle);
  }
};
