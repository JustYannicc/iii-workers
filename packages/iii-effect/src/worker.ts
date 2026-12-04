// The worker connection as a Layer, functions served from Effect handlers, and calls and
// observers as Effects.
import { AsyncLocalStorage } from "node:async_hooks";

import * as OtelTracer from "@effect/opentelemetry/OtelTracer";
import { context as otelContext, trace } from "@opentelemetry/api";
import { Cause, Context, Effect, Exit, FiberSet, Layer } from "effect";
import { initLoggerLayer, loggerLayer } from "evlog/effect";
import type { EvlogLogger } from "evlog/effect";
import { registerWorker } from "iii-sdk";
import type {
  IIIClient,
  ObserveSource,
  ObserverHandle,
  ObserverOptions,
} from "iii-sdk";

import { codeOf, ObserveFailed } from "./errors.ts";
import type { CallFailed, InvalidInput } from "./errors.ts";
import {
  callFailure,
  decodeInput,
  decodeOutput,
  encodeInput,
  encodeOutput,
  registration,
  wireError,
} from "./fn.ts";
import type { FunctionSpec } from "./fn.ts";
import { asWideEvent, engineDrain } from "./wide-event.ts";

/** The connected worker: the SDK client and the worker's name. */
export class IIIWorker extends Context.Service<
  IIIWorker,
  { readonly client: IIIClient; readonly name: string }
>()("iii-effect/IIIWorker") {}

/**
 * Runs a function inside the async context of the invocation being handled, so the SDK records
 * that invocation as the caller of the calls a handler makes. Effect's scheduler does not carry
 * Node's AsyncLocalStorage from one fiber step to the next.
 */
const InvocationScope = Context.Reference<<T>(run: () => T) => T>(
  "iii-effect/InvocationScope",
  { defaultValue: () => (run) => run() }
);

export interface WorkerOptions {
  /** Registry name of the worker, such as `signalbox-hello`. */
  readonly name: string;
  readonly description: string;
  /** Engine address; defaults to `III_URL`, then the local engine. */
  readonly url?: string;
}

const connection = (options: WorkerOptions) =>
  Layer.effect(
    IIIWorker,
    Effect.acquireRelease(
      Effect.sync(() => ({
        client: registerWorker(options.url, {
          // Spans and logs carry the worker's name, unless OTEL_SERVICE_NAME says otherwise.
          otel: { serviceName: process.env.OTEL_SERVICE_NAME ?? options.name },
          workerDescription: options.description,
          workerName: options.name,
        }),
        name: options.name,
      })),
      ({ client }) =>
        Effect.promise(async () => {
          await client.shutdown();
        })
    )
  );

/**
 * Connect to the engine as `options.name`. Effect spans join the engine's traces, every function
 * invocation is one evlog wide event sent to the engine's logs, and `Effect.log*` lands on it.
 * Closing the layer flushes the events and leaves the engine.
 */
export const layer = (options: WorkerOptions): Layer.Layer<IIIWorker> =>
  Layer.mergeAll(
    OtelTracer.layerGlobal,
    initLoggerLayer({ drain: engineDrain, env: { service: options.name } }),
    loggerLayer()
  ).pipe(Layer.provideMerge(connection(options)));

/** A function's contract with its handler, ready to be served. */
export interface Implementation<R> {
  readonly spec: FunctionSpec<unknown, unknown, unknown>;
  /** Decode the payload, run the handler, encode its result. */
  readonly run: (payload: unknown) => Effect.Effect<unknown, unknown, R>;
}

/** Pair a contract with its handler. Input arrives decoded; the result is encoded for the wire. */
export const implement = <I, O, E, R>(
  spec: FunctionSpec<I, O, E>,
  handler: (input: I) => Effect.Effect<O, E, R>
): Implementation<R> => ({
  run: (payload): Effect.Effect<unknown, E | InvalidInput, R> =>
    decodeInput(spec, payload).pipe(
      Effect.flatMap(handler),
      Effect.flatMap((output) => encodeOutput(spec, output))
    ),
  spec,
});

/** The Effect one invocation runs: in the invocation's trace and async context, as one wide event. */
const invocation = <R>(
  implementation: Implementation<R>,
  worker: IIIWorker["Service"],
  payload: unknown
) => {
  const parent = trace.getActiveSpan()?.spanContext();
  const program = implementation.run(payload).pipe(
    asWideEvent({
      functionId: implementation.spec.id,
      invocation: worker.client.currentInvocation(),
      workerName: worker.name,
    }),
    Effect.provideService(InvocationScope, AsyncLocalStorage.snapshot())
  );
  return parent === undefined
    ? program
    : OtelTracer.withSpanContext(program, parent);
};

/**
 * Register the functions on the worker for as long as the layer lives. A handler that fails with
 * a typed failure, gets invalid input or dies fails the call; shutting down interrupts it.
 */
export const serve = <R>(
  ...implementations: readonly Implementation<R>[]
): Layer.Layer<never, never, IIIWorker | Exclude<R, EvlogLogger>> =>
  Layer.effectDiscard(
    Effect.gen(function* serveFunctions() {
      const worker = yield* IIIWorker;
      const runPromise =
        yield* FiberSet.makeRuntimePromise<Exclude<R, EvlogLogger>>();
      for (const implementation of implementations) {
        const { spec } = implementation;
        const handler = async (payload: unknown): Promise<unknown> => {
          const exit = await runPromise(
            Effect.exit(invocation(implementation, worker, payload))
          );
          if (Exit.isSuccess(exit)) {
            return exit.value;
          }
          throw wireError(spec, exit.cause);
        };
        const ref = worker.client.registerFunction(
          spec.id,
          handler,
          registration(spec)
        );
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            ref.unregister();
          })
        );
      }
    })
  );

export interface CallOptions {
  readonly timeoutMs?: number;
}

/** Call a function by its contract: input encoded, result decoded, its typed failures kept. */
export const call = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  options: CallOptions = {}
): Effect.Effect<O, E | CallFailed, IIIWorker> =>
  Effect.gen(function* callFunction() {
    const { client } = yield* IIIWorker;
    const inInvocation = yield* InvocationScope;
    const payload = yield* encodeInput(spec, input);
    const timeout =
      options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs };
    const send = async () =>
      await client.call<unknown, unknown>({
        function_id: spec.id,
        payload,
        ...timeout,
      });
    const result = yield* Effect.tryPromise({
      catch: (error) => error,
      try: async () => {
        // The Effect span is the active OpenTelemetry context here, so the call joins its trace.
        const active = otelContext.active();
        return await inInvocation(
          async () => await otelContext.with(active, send)
        );
      },
    }).pipe(Effect.catch((error) => callFailure(spec, error)));
    return yield* decodeOutput(spec, result);
  }).pipe(Effect.withSpan(`call ${spec.id}`));

type FunctionRef = string | FunctionSpec<unknown, unknown, unknown>;

const functionId = (ref: FunctionRef) =>
  typeof ref === "string" ? ref : ref.id;

/**
 * Run `target` on every call of `source` for as long as the scope lives. Succeeds once the
 * observer is active; the observer is disposed when the scope closes.
 */
export const observe = (
  source: FunctionRef | ObserveSource,
  target: FunctionRef,
  options: ObserverOptions = {}
) =>
  Effect.gen(function* observeFunction() {
    const { client } = yield* IIIWorker;
    const from =
      typeof source === "object" && "function_id" in source
        ? source
        : functionId(source);
    const handle: ObserverHandle = yield* Effect.acquireRelease(
      Effect.sync(() => client.observe(from, functionId(target), options)),
      (observer) =>
        Effect.promise(async () => {
          await observer.dispose();
        })
    );
    yield* Effect.tryPromise({
      catch: (error) =>
        new ObserveFailed({
          code: codeOf(error),
          message: error instanceof Error ? error.message : String(error),
        }),
      try: async () => {
        await handle.ready();
      },
    });
    return handle;
  });

/**
 * Run a worker until SIGINT or SIGTERM, then close its layer: in-flight invocations are
 * interrupted, wide events flushed, the engine left. Exits non-zero when the layer fails.
 */
export const runMain = <E>(main: Layer.Layer<never, E>): void => {
  const controller = new AbortController();
  const stop = () => {
    controller.abort();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const run = async () => {
    const exit = await Effect.runPromiseExit(Layer.launch(main), {
      signal: controller.signal,
    });
    const failed = Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause);
    if (failed) {
      console.error(Cause.pretty(exit.cause));
    }
    process.exit(failed ? 1 : 0);
  };
  void run();
};
