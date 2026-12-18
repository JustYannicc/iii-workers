// Calls and observers as Effects, typed by the callee's contract.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { AnySpec, FunctionSpec } from "./contract.ts";
import { CallFailed } from "./failures.ts";
import type { ObserveFailed } from "./failures.ts";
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

/** A failed invoke as the call surfaces it, by the callee's contract. */
const failureOf =
  <I, O, E>(spec: FunctionSpec<I, O, E>) =>
  (error: CallFailed) =>
    callFailure(spec, error);

/**
 * Encodes `input` and builds the worker's invoke of it, which `call` runs at once. This frame ends
 * there, so what waits for the answer holds nothing of the input or the payload.
 */
const handOver = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  options: CallOptions
) =>
  Effect.gen(function* encodeAndHandOver() {
    const worker = yield* IIIWorker;
    const payload = yield* encodeInput(spec, input);
    return worker.invoke({
      dispatch: options.dispatch,
      functionId: spec.id,
      metadata: options.metadata,
      namespace: options.namespace,
      payload,
      timeout:
        options.timeout === undefined
          ? undefined
          : Duration.fromInputUnsafe(options.timeout),
    });
  });

/**
 * Call a function by its contract: input encoded, result decoded, its typed failures kept. While
 * the answer is outstanding nothing of the call holds the input or the payload it sent (a client
 * may hold a call while its connection is down, and a payload can carry a secret); only the
 * Effect itself does, for as long as its caller keeps it.
 */
export const call = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  options: CallOptions = {}
): Effect.Effect<O, E | CallFailed, IIIWorker> =>
  handOver(spec, input, options).pipe(
    // The handler wraps the step that runs the invoke, not the invoke itself: a wrapper the fiber
    // keeps while it waits would keep the invoke, and with it the request.
    Effect.flatten,
    Effect.catch(failureOf(spec)),
    Effect.flatMap((result) => decodeOutput(spec, result)),
    Effect.withSpan(`call ${spec.id}`)
  );

type FunctionRef = string | AnySpec;

const functionId = (ref: FunctionRef) =>
  typeof ref === "string" ? ref : ref.id;

/** A raise's options: a call's, without `dispatch`, which is always `remote`. */
export type RaiseOptions = Omit<CallOptions, "dispatch">;

/**
 * Raise an event this worker hosts (`<worker>::on-<thing>`): always through the engine, so an
 * answer means the engine took the event and passes it on to observers itself, and a refusal
 * means it did not. A plain `call` of a function the worker hosts runs it in this process: its
 * observers are fed from a buffer the SDK sends a few milliseconds after the answer, lost if the
 * worker stops right after. Tell what a failure proves with `neverLanded`.
 */
export const raise = <I, O, E>(
  event: FunctionSpec<I, O, E>,
  input: I,
  options: RaiseOptions = {}
): Effect.Effect<O, E | CallFailed, IIIWorker> =>
  call(event, input, { ...options, dispatch: "remote" });

const NEVER_LANDED = new Set(["function_not_found", "FORBIDDEN"]);

/**
 * Whether a failed `raise` never reached anyone: the engine refused it (`function_not_found`,
 * `FORBIDDEN`), so the event is still due. Any other failure may have landed (`TIMEOUT`, an
 * interruption, a lost answer; a raise made while the worker had no connection is held by the
 * SDK and fails as `TIMEOUT`, which does not say whether it was sent).
 */
export const neverLanded = (failure: { readonly _tag: string }): boolean =>
  failure instanceof CallFailed && NEVER_LANDED.has(failure.code);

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

/**
 * Whether anything observes `ref`, a function this worker hosts, as the engine last told it:
 * skip work nobody would receive. False while the connection is down.
 */
export const isObserved = (
  ref: FunctionRef
): Effect.Effect<boolean, never, IIIWorker> =>
  Effect.gen(function* isObservedByAnyone() {
    const worker = yield* IIIWorker;
    return worker.isObserved(functionId(ref));
  });
