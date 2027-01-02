// A worker without an engine, for tests: functions served on it are called in memory, with the
// same failure path, wide events, caller and trace as on a real engine, and with the field the engine
// puts into a call's payload (test-caller-field.ts).
import { Duration, Effect, Layer, Option, Schema, Stream } from "effect";
import type { WideEvent } from "evlog";
import { initLoggerLayer, loggerLayer } from "evlog/effect";

import type { Recognition } from "./caller-directory.ts";
import { CallerWait } from "./caller.ts";
import { messageOf } from "./errors.ts";
import { CallFailed, ObserveFailed } from "./failures.ts";
import { namingLoggers } from "./logged-failures.ts";
import { CurrentInvocation, IIIWorker } from "./service.ts";
import type {
  Handler,
  IncomingCall,
  ObserveOptions,
  ObserverFilter,
  ObserverRefusal,
  ObserveSource,
  Request,
} from "./service.ts";
import { memoryState } from "./state.ts";
import { asDelivered, connectionFor } from "./test-caller-field.ts";
import { noTraceHeadersOut } from "./trace-headers.ts";

/**
 * In tests only: a call whose metadata names `__test_observer` arrives as an activation of that
 * observer, as the engine's would (a cron tick, an observed event), so a test can tell a handler
 * that acts only on the engine's delivery from one called directly. On an engine only the engine
 * sets an invocation's observer.
 */
const TestObserver = Schema.Struct({ __test_observer: Schema.String });
const observerOf = (metadata: Request["metadata"]) =>
  Schema.decodeUnknownOption(TestObserver)(metadata).pipe(
    Option.map((named) => named.__test_observer),
    Option.getOrUndefined
  );

export interface TestLayerOptions {
  /** The worker's name; `test-worker` when absent. */
  readonly name?: string;
  /**
   * The caller of a call made from outside any invocation, as if that worker and function had
   * made it (such as `{ worker: "harness" }` for the agent harness). None when absent, as on the
   * engine. Supply `invocation` to model the engine-stamped caller invocation. A call made from
   * inside an invocation names that invocation, either way.
   */
  readonly caller?: {
    readonly function?: string;
    readonly invocation?: string;
    readonly worker: string;
    /**
     * What the engine says of the caller's connection: that it is that worker, in the same
     * namespace, unless the test says otherwise.
     */
    readonly recognised?: Recognition;
    /** What the call carries along, as `Invocation.carried`. */
    readonly carried?: Readonly<Record<string, string>> | undefined;
  };
  /** Called with every wide event, after the same preparation the engine's copy gets. */
  readonly onEvent?: (event: WideEvent) => void;
  /**
   * Called with every observer the worker sets up. Observers never fire here: a test fires one
   * by calling its target with the payload the source would send.
   */
  readonly onObserve?: (observer: {
    readonly source: ObserveSource;
    readonly target: string;
    readonly options: ObserveOptions;
  }) => void;
  /**
   * The failure the engine refuses an observer with, or none when it takes it, asked at every
   * try: for what a worker does while the function it observes is not there yet.
   */
  readonly refuseObserver?: (
    source: ObserveSource
  ) => ObserveFailed | undefined;
  /**
   * Whether a function this worker hosts has an observer, as `isObserved` answers it. Nobody
   * observes anything unless this says so, nor what the worker refuses with `refuseObservers`.
   */
  readonly observed?: (functionId: string) => boolean;
  /**
   * The filters of a function's observers, as `observerFilters` answers them: one without filters
   * where `observed` says there is an observer, unless this names them.
   */
  readonly observers?: (functionId: string) => readonly ObserverFilter[];
  /** What a function's observers asked for, as `observerArgs` answers it. Nothing unless this says so. */
  readonly observerArgs?: (functionId: string) => readonly unknown[];
  /** How long running invocations may finish when the layer closes. Default 0. */
  readonly shutdownGrace?: Duration.Input;
  /**
   * iii's state worker, in memory: what sessions are stored in. Pass one `memoryState()` to two
   * test layers to test a restart, or two copies of a worker; each layer has its own otherwise.
   */
  readonly state?: MemoryState;
  /**
   * Runs around every call this layer sends (to the in-memory state worker or to a function
   * served on it): `proceed` makes the call. Delay it to interleave two copies, fail with
   * `CallFailed` instead (the state worker away, a `TIMEOUT`), or proceed and then fail (the
   * answer lost after the work was done).
   */
  readonly intercept?: (
    call: {
      readonly functionId: string;
      readonly payload: unknown;
      /** How the caller asked for it to run: `remote` means through the engine. */
      readonly dispatch: "auto" | "remote" | undefined;
      readonly action: Request["action"];
    },
    proceed: Effect.Effect<unknown, CallFailed>
  ) => Effect.Effect<unknown, CallFailed>;
  /** Emits each time the test says the connection to the engine came back. Never, by default. */
  readonly reconnects?: Stream.Stream<void>;
}

/** iii's state worker in memory, for `testLayer({ state })`. */
export type MemoryState = ReturnType<typeof memoryState>;

/** Build and runtime metadata that can contain a test's planted values by chance. */
const GENERATED = new Set([
  "commitHash",
  "duration",
  "durationMs",
  "parentSpanId",
  "spanId",
  "timestamp",
  "traceId",
]);

/**
 * Wide events as JSON without the build commit, trace and span ids, timestamp or duration.
 * A hash or clock reading can contain a short number such as `72500` by chance.
 * Only top-level metadata is removed so tests still see the handler's fields.
 */
export const eventText = (events: readonly WideEvent[]): string =>
  JSON.stringify(
    events.map((event) =>
      Object.fromEntries(
        Object.entries(event).filter(([key]) => !GENERATED.has(key))
      )
    )
  );

const inMemory = (options: TestLayerOptions) =>
  Effect.sync((): IIIWorker["Service"] => {
    const name = options.name ?? "test-worker";
    const functions = new Map<string, Handler>();
    const state = options.state ?? memoryState();
    let invocations = 0;
    const refusals = new Map<string, ObserverRefusal>();
    const refusedNow = (id: string) => {
      const refusal = refusals.get(id);
      return refusal === undefined ? undefined : new ObserveFailed(refusal);
    };
    const isObserved = (id: string) =>
      !refusals.has(id) && options.observed?.(id) === true;
    const intercept = options.intercept ?? ((_call, proceed) => proceed);
    const invoke = (request: Request) =>
      Effect.gen(function* invokeInMemory() {
        const fail = (code: string, message: string) =>
          new CallFailed({ code, functionId: request.functionId, message });
        if (request.action?.type === "enqueue") {
          return yield* fail(
            "enqueue_error",
            "No queue provider on testLayer. Supply one with intercept."
          );
        }
        // Like the engine's own workers: answered without an invocation of their own, and a
        // failure is the caller's `CallFailed`, as the engine reports it.
        const builtin = yield* Effect.try({
          catch: (error) => fail("invocation_failed", messageOf(error)),
          try: () => state(request.functionId, request.payload),
        });
        if (builtin !== undefined) {
          return builtin.value;
        }
        const handler = functions.get(request.functionId);
        if (handler === undefined) {
          return yield* fail(
            "function_not_found",
            `${request.functionId} is not registered`
          );
        }
        const caller = yield* CurrentInvocation;
        const span = yield* Effect.option(Effect.currentSpan);
        invocations += 1;
        // As the SDK: a call made outside any invocation names no caller, unless the test says
        // which worker it stands for.
        const outside =
          options.caller === undefined
            ? undefined
            : {
                function: options.caller.function,
                invocation: options.caller.invocation,
                worker: options.caller.worker,
              };
        const sender = {
          activation: observerOf(request.metadata) !== undefined,
          from: caller?.functionId,
          worker: caller === undefined ? options.caller?.worker : name,
        };
        const delivered = asDelivered(request, sender);
        const incoming: IncomingCall = {
          invocation: {
            caller:
              caller === undefined
                ? outside
                : {
                    function: caller.functionId,
                    invocation: caller.invocationId,
                    worker: name,
                  },
            carried: options.caller?.carried,
            connection: connectionFor(request, sender),
            functionId: request.functionId,
            invocationId: `test-${invocations}`,
            metadata: request.metadata,
            observer: observerOf(request.metadata),
            recognised: Effect.succeed(
              caller === undefined
                ? (options.caller?.recognised ?? "recognised")
                : "recognised"
            ),
            within: undefined,
          },
          parent: span.pipe(
            Option.map(({ sampled, spanId, traceId }) => ({
              sampled,
              spanId,
              traceId,
            })),
            Option.getOrUndefined
          ),
        };
        const result = Effect.tryPromise({
          catch: (error) => fail("invocation_failed", messageOf(error)),
          try: async () => await handler(delivered, incoming),
        });
        if (request.timeout === undefined) {
          return yield* result;
        }
        const { timeout } = request;
        return yield* result.pipe(
          Effect.timeoutOption(timeout),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  fail("TIMEOUT", `timed out after ${Duration.format(timeout)}`)
                ),
              onSome: Effect.succeed,
            })
          )
        );
      });
    return {
      invoke: (request) =>
        intercept(
          {
            action: request.action,
            dispatch: request.dispatch,
            functionId: request.functionId,
            payload: request.payload,
          },
          invoke(request)
        ),
      isObserved,
      name,
      observerFilters:
        options.observers ??
        ((functionId) => (isObserved(functionId) ? [{}] : [])),
      observerArgs: options.observerArgs ?? (() => []),
      observe: (source, target, observeOptions) =>
        Effect.suspend(() => {
          const refused =
            options.refuseObserver?.(source) ?? refusedNow(source.function_id);
          if (refused !== undefined) {
            return Effect.fail(refused);
          }
          options.onObserve?.({ options: observeOptions, source, target });
          return Effect.void;
        }),
      observerStates: (source, target) =>
        Stream.unwrap(
          Effect.sync(() => {
            options.onObserve?.({ options: {}, source, target });
            return Stream.concat(Stream.succeed("active"), Stream.never);
          })
        ),
      refuseObservers: (functionId, refusal) =>
        Effect.sync(() => {
          if (refusal === undefined) {
            refusals.delete(functionId);
          } else {
            refusals.set(functionId, refusal);
          }
        }),
      reconnects: options.reconnects ?? Stream.never,
      register: (id, handler) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            functions.set(id, handler);
          }),
          () =>
            Effect.sync(() => {
              functions.delete(id);
            })
        ),
      shutdownGrace: Duration.fromInputUnsafe(options.shutdownGrace ?? 0),
    };
  });

/**
 * A worker for tests: serve implementations on it (your own, or stand-ins for the functions they
 * call) and `call` them, with no engine. Observers are accepted and never fire. Requests out carry
 * no trace headers, as on `layer()`. A payload that is an object arrives with `_caller_worker_id` in
 * it, as it does on an engine: a made-up connection id, one per caller, or the one a call's metadata
 * names as `__test_connection`. `callerConnection` answers the same one. An activation
 * (`__test_observer`) and a call of a worker's own function from inside it have none.
 */
export const testLayer = (
  options: TestLayerOptions = {}
): Layer.Layer<IIIWorker> =>
  Layer.mergeAll(
    initLoggerLayer({
      drain: ({ event }) => {
        options.onEvent?.(event);
      },
      silent: true,
    }),
    namingLoggers.pipe(Layer.provide(loggerLayer())),
    noTraceHeadersOut,
    Layer.succeed(CallerWait, Duration.zero)
  ).pipe(Layer.provideMerge(Layer.effect(IIIWorker, inMemory(options))));
