// Calls and observers as Effects, typed by the callee's contract.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { AnySpec, FunctionSpec } from "./contract.ts";
import type { CallFailed, ObserveFailed } from "./failures.ts";
import { IIIWorker } from "./service.ts";
import type { ObserveOptions, ObserveSource } from "./service.ts";
import { callFailure, decodeOutput, encodeInput } from "./wire-call.ts";

export interface CallOptions {
  /** How long to wait for the result; the engine's default when absent. */
  readonly timeout?: Duration.Input;
  /** Any JSON, handed to the callee beside the payload. */
  readonly metadata?: unknown;
  /** The namespace to route to; this worker's own when absent. */
  readonly namespace?: string;
  /** `remote` always goes through the engine, even for a function this worker hosts. */
  readonly dispatch?: "auto" | "remote";
}

/** Call a function by its contract: input encoded, result decoded, its typed failures kept. */
export const call = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  options: CallOptions = {}
): Effect.Effect<O, E | CallFailed, IIIWorker> =>
  Effect.gen(function* callFunction() {
    const worker = yield* IIIWorker;
    const payload = yield* encodeInput(spec, input);
    const result = yield* worker
      .invoke({
        dispatch: options.dispatch,
        functionId: spec.id,
        metadata: options.metadata,
        namespace: options.namespace,
        payload,
        timeout:
          options.timeout === undefined
            ? undefined
            : Duration.fromInputUnsafe(options.timeout),
      })
      .pipe(Effect.catch((error) => callFailure(spec, error)));
    return yield* decodeOutput(spec, result);
  }).pipe(Effect.withSpan(`call ${spec.id}`));

type FunctionRef = string | AnySpec;

const functionId = (ref: FunctionRef) =>
  typeof ref === "string" ? ref : ref.id;

/**
 * Run `target` on every call of `source` for as long as the scope lives. Succeeds once the
 * observer is active; the observer is disposed when the scope closes. `options` limit it, such
 * as `max_in_flight: 1` for a target that must not overlap itself.
 */
export const observe = (
  source: FunctionRef | ObserveSource,
  target: FunctionRef,
  options: ObserveOptions = {}
): Effect.Effect<void, ObserveFailed, IIIWorker | Scope.Scope> =>
  Effect.gen(function* observeFunction() {
    const worker = yield* IIIWorker;
    yield* worker.observe(
      typeof source === "object" && "function_id" in source
        ? source
        : { function_id: functionId(source) },
      functionId(target),
      options
    );
  });

/**
 * Emits each time the connection to the engine is back after it was lost: when to re-read what
 * may have changed, or been missed, while the worker was away.
 */
export const reconnects: Stream.Stream<void, never, IIIWorker> = Stream.unwrap(
  Effect.gen(function* reconnectsOfWorker() {
    const worker = yield* IIIWorker;
    return worker.reconnects;
  })
);
