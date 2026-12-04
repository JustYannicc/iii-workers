// A worker without an engine, for tests: functions served on it are called in memory, with the
// same failure path, wide events, caller and trace as on a real engine.
import { Duration, Effect, Layer, Option, Stream } from "effect";
import type { WideEvent } from "evlog";
import { initLoggerLayer, loggerLayer } from "evlog/effect";

import { CallFailed, messageOf } from "./errors.ts";
import { CurrentInvocation, IIIWorker } from "./service.ts";
import type { Handler, IncomingCall } from "./service.ts";
import { memoryState } from "./state.ts";

export interface TestLayerOptions {
  /** The worker's name; `test-worker` when absent. */
  readonly name?: string;
  /** Called with every wide event, after the same preparation the engine's copy gets. */
  readonly onEvent?: (event: WideEvent) => void;
  /** How long running invocations may finish when the layer closes. Default 0. */
  readonly shutdownGrace?: Duration.Input;
  /**
   * iii's state worker, in memory: what sessions are stored in. Pass one `memoryState()` to two
   * test layers to test a restart, or two copies of a worker; each layer has its own otherwise.
   */
  readonly state?: MemoryState;
}

/** iii's state worker in memory, for `testLayer({ state })`. */
export type MemoryState = ReturnType<typeof memoryState>;

const inMemory = (options: TestLayerOptions) =>
  Effect.sync((): IIIWorker["Service"] => {
    const name = options.name ?? "test-worker";
    const functions = new Map<string, Handler>();
    const state = options.state ?? memoryState();
    let invocations = 0;
    return {
      invoke: (request) =>
        Effect.gen(function* invokeInMemory() {
          const fail = (code: string, message: string) =>
            new CallFailed({ code, functionId: request.functionId, message });
          // Like the engine's own workers: answered without an invocation of their own.
          const builtin = state(request.functionId, request.payload);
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
          const incoming: IncomingCall = {
            invocation: {
              // As the SDK: a call made outside any invocation names no caller.
              caller:
                caller === undefined
                  ? undefined
                  : {
                      function: caller.functionId,
                      invocation: caller.invocationId,
                      worker: name,
                    },
              functionId: request.functionId,
              invocationId: `test-${invocations}`,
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
            try: async () => await handler(request.payload, incoming),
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
                    fail(
                      "TIMEOUT",
                      `timed out after ${Duration.format(timeout)}`
                    )
                  ),
                onSome: Effect.succeed,
              })
            )
          );
        }),
      name,
      observe: () => Effect.void,
      reconnects: Stream.never,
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
 * call) and `call` them, with no engine. Observers are accepted and never fire.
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
    loggerLayer()
  ).pipe(Layer.provideMerge(Layer.effect(IIIWorker, inMemory(options))));
