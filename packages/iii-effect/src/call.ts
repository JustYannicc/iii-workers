import * as Cause from "effect/Cause";
// Calls and observers as Effects, typed by the callee's contract.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { constUndefined } from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { AnySpec, FunctionSpec, WireSchema } from "./contract.ts";
import { failureDetail } from "./failure-detail-contract.ts";
import * as FailureIdentifiers from "./failure-identifiers.ts";
import { CallFailed } from "./failures.ts";
import type { ObserveFailed } from "./failures.ts";
import { ownerOfId } from "./owner-of-id.ts";
import { CurrentInvocation, IIIWorker } from "./service.ts";
import type {
  ObserveOptions,
  ObserverFilter,
  ObserverRefusal,
  ObserveSource,
} from "./service.ts";
import {
  callFailure,
  decodeOutput,
  encodeInput,
  isWordOf,
} from "./wire-call.ts";

export interface CallOptions {
  /** How long to wait for the result; the engine's default when absent. */
  readonly timeout?: Duration.Input;
  /** Any JSON, handed to the callee beside the payload. */
  readonly metadata?: FailureIdentifiers.CallMetadata;
  /** The namespace to route to; this worker's own when absent. */
  readonly namespace?: string;
  /** `remote` always goes through the engine, even for a function this worker hosts. */
  readonly dispatch?: "auto" | "remote";
  /**
   * This call only reads, where the contract cannot say so of every call, as of `connect::request`
   * with a GET. Only what reads is made again by itself (`CallAgain`).
   */
  readonly reads?: boolean;
}

interface CallDeadline {
  value: bigint | undefined;
}

/**
 * Encodes `input` and builds the worker's invoke of it, which `call` runs at once. This frame ends
 * there, so what waits for the answer holds nothing of the input or the payload.
 */
const handOver = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  options: CallOptions,
  deadline: CallDeadline | undefined,
  queue?: string
) =>
  Effect.gen(function* encodeAndHandOver() {
    if (deadline !== undefined) {
      const startedAt = yield* Clock.monotonicTimeNanos;
      deadline.value = deadlineFrom(startedAt, options);
    }
    const worker = yield* IIIWorker;
    const payload = yield* encodeInput(spec, input);
    return worker.invoke({
      action: queue === undefined ? undefined : { queue, type: "enqueue" },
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

const deadlineFrom = (startedAt: bigint, options: CallOptions) => {
  const timeout = Duration.fromInputUnsafe(options.timeout ?? "30 seconds");
  return Option.getOrUndefined(
    Option.map(Duration.toNanos(timeout), (nanos) => startedAt + nanos)
  );
};

/** Whether the detail read can use the caller's metadata exactly as supplied. */
const canResolveFailureDetails = (
  metadata: FailureIdentifiers.CallMetadata,
  parentMetadata: FailureIdentifiers.CallMetadata
): boolean => {
  const parentRecord = FailureIdentifiers.recordMetadata(parentMetadata);
  if (
    parentRecord === undefined ||
    !Object.hasOwn(
      parentRecord,
      FailureIdentifiers.HARNESS_SESSION_METADATA_KEY
    )
  ) {
    return true;
  }
  const parentSession = FailureIdentifiers.harnessSessionOf(parentMetadata);
  return (
    parentSession !== undefined &&
    FailureIdentifiers.harnessSessionOf(metadata) === parentSession
  );
};

/** A failed invoke as the call surfaces it, by the callee's contract. */
const failureOf =
  <I, O, E>(
    spec: FunctionSpec<I, O, E>,
    options: CallOptions,
    resolveReferences: boolean,
    deadline: CallDeadline | undefined
  ) =>
  (error: CallFailed) => {
    if (deadline === undefined) {
      return callFailure(spec, error);
    }
    return Effect.gen(function* decodeCallFailure() {
      const invocation = yield* CurrentInvocation;
      const parentMetadata = Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.Json)(invocation?.metadata)
      );
      const canReadDetail = canResolveFailureDetails(
        options.metadata,
        parentMetadata
      );
      const now = yield* Clock.monotonicTimeNanos;
      const deadlineAt = deadline.value;
      const remaining = deadlineAt === undefined ? undefined : deadlineAt - now;
      const maxDetailTimeout = Duration.toNanosUnsafe(
        Duration.millis(FailureIdentifiers.FAILURE_DETAIL_TIMEOUT_MS)
      );
      const forDetail =
        remaining === undefined || remaining > maxDetailTimeout
          ? maxDetailTimeout
          : remaining;
      const detailTimeout =
        forDetail > 0n ? Duration.nanos(forDetail) : undefined;
      const resolveDetail =
        resolveReferences && canReadDetail && detailTimeout !== undefined
          ? (reference: string) => {
              const detailSpec = failureDetail(ownerOfId(spec.id));
              const detailOptions: CallOptions = {
                ...options,
                dispatch: "remote",
                timeout: detailTimeout,
              };
              return callInternal(
                detailSpec,
                { reference },
                detailOptions,
                false
              ).pipe(
                Effect.map(({ secret }) => secret),
                Effect.catchCause((cause) =>
                  Cause.hasInterrupts(cause)
                    ? Effect.interrupt
                    : Effect.fail(
                        new CallFailed({
                          code: "failure_detail_unavailable",
                          functionId: detailSpec.id,
                          message: "failure detail is unavailable",
                        })
                      )
                )
              );
            }
          : undefined;
      return yield* callFailure(spec, error, resolveDetail, detailTimeout);
    });
  };

/** Makes a call of a function again where that is right; `reads` as its caller said it. */
export type CallsAgain = <A, E, R>(
  made: Effect.Effect<A, E, R>,
  spec: Pick<AnySpec, "id" | "readOnly">,
  reads: boolean
) => Effect.Effect<A, E, R>;

/**
 * How `call` makes a call again that never started, since the engine did not say who made it: one
 * that reads, never a write.
 * `serve` says how (calls-again.ts) around the handler of a function that acts in a person's name
 * (`onBehalf`). Each try has the call's whole timeout. Elsewhere, on a page too, the caller decides,
 * and a call holds nothing of its input meanwhile.
 */
export const CallAgain = Context.Reference<CallsAgain | undefined>(
  "iii-effect/CallAgain",
  { defaultValue: constUndefined }
);

/**
 * Runs `made` without that: a read in it that never started fails, for whoever repeats `made` as a
 * whole and counts its tries (a look whether something is still as approved, and the write after it).
 */
export const withoutCallsAgain = <A, E, R>(
  made: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> => Effect.provideService(made, CallAgain, undefined);

/**
 * Call a function by its contract: input encoded, result decoded, its typed failures kept. While
 * the answer is outstanding nothing of the call holds the input or the payload it sent (a client
 * may hold a call while its connection is down, and a payload can carry a secret); only the
 * Effect itself does, for as long as its caller keeps it.
 */
const callInternal = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  options: CallOptions,
  resolveReferences: boolean
): Effect.Effect<O, E | CallFailed, IIIWorker> => {
  const callWith = (deadline: CallDeadline | undefined) =>
    handOver(spec, input, options, deadline).pipe(
      Effect.flatten,
      Effect.catch(failureOf(spec, options, resolveReferences, deadline)),
      Effect.catchIf(
        (failure): failure is CallFailed => failure instanceof CallFailed,
        (failure) =>
          IIIWorker.use(({ presentFailure }) =>
            Effect.fail(presentFailure?.(failure) ?? failure)
          )
      ),
      Effect.flatMap((result) => decodeOutput(spec, result))
    );
  const needsDeadline = resolveReferences && spec.json.error !== undefined;
  const effect = needsDeadline
    ? Effect.suspend(() => callWith({ value: undefined }))
    : callWith(undefined);
  return CallAgain.use((again) =>
    again === undefined ? effect : again(effect, spec, options.reads === true)
  ).pipe(Effect.withSpan(`call ${spec.id}`));
};

export const call = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  options: CallOptions = {}
): Effect.Effect<O, E | CallFailed, IIIWorker> =>
  callInternal(spec, input, options, true);

const receipt = Schema.decodeUnknownEffect(
  Schema.Struct({ messageReceiptId: Schema.NonEmptyString })
);

/** The engine acknowledges storage. The consumer's output and failures belong to delivery. */
export const enqueue = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  queue: string,
  options: Omit<CallOptions, "dispatch"> = {}
): Effect.Effect<string, CallFailed, IIIWorker> =>
  handOver(spec, input, options, undefined, queue).pipe(
    Effect.flatten,
    Effect.flatMap((answer) =>
      receipt(answer).pipe(
        Effect.mapError(
          (issue) =>
            new CallFailed({
              code: "invalid_output",
              functionId: spec.id,
              message: issue.message,
            })
        )
      )
    ),
    Effect.map(({ messageReceiptId }) => messageReceiptId),
    Effect.withSpan(`enqueue ${spec.id}`)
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

const NEVER_LANDED = new Set([
  "caller_unanswered",
  "function_not_found",
  "FORBIDDEN",
]);

/**
 * Whether a failed `raise` or `call` of `of` never reached its handler: the engine refused it
 * (`function_not_found`, `FORBIDDEN`), or did not say who called one that asks
 * (`caller_unanswered`), so nothing was done and it is still due. A failure `of` passes on from a call of its own proves
 * nothing, whatever its code: `of` may have acted before. Any other failure may have landed (`TIMEOUT`, an
 * interruption, a lost answer; a raise made while the worker had no connection is held by the
 * SDK and fails as `TIMEOUT`, which does not say whether it was sent).
 */
export const neverLanded = (
  failure: { readonly _tag: string },
  of: FunctionRef
): boolean =>
  failure instanceof CallFailed &&
  NEVER_LANDED.has(failure.code) &&
  isWordOf(failure, functionId(of));

/**
 * Whether the function called ran, though its answer could not be written (`answer_unwritten`): a call
 * that changes something is not to be made again. False says nothing: other failures may have run too.
 * It speaks of `failure.functionId`, which is a function further down when the one called passed the
 * failure on: then both ran, and whether the one called may be made again is not said.
 */
export const ranUnwritten = (failure: { readonly _tag: string }): boolean =>
  failure instanceof CallFailed && failure.code === "answer_unwritten";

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

/**
 * Refuses every observer of `ref`, a function this worker hosts, with a code and a sentence that
 * says why, and drops those active now with the same: for an event a person can switch off. Called
 * without a refusal it takes observers again, but none back that it refused: whoever was refused
 * has to observe once more. Call it before `ref` is served when it is to be refused from the start.
 *
 * The engine hands a restarted worker the observers that were there, and one refused by mistake then
 * is lost to its listener: where a setting decides, serve `ref` only once the settings are `loaded`,
 * since until then they are the defaults. An observer of a function nobody serves yet waits.
 */
export const refuseObservers = (
  ref: FunctionRef,
  refusal: ObserverRefusal | undefined
): Effect.Effect<void, never, IIIWorker> =>
  Effect.gen(function* refuseObserversOf() {
    const worker = yield* IIIWorker;
    yield* worker.refuseObservers(functionId(ref), refusal);
  });

/**
 * What each observer of `ref`, an event of this worker with `args`, asked for. Args that do not fit are
 * left out: the engine accepts none, so they are of another version of the event.
 */
export const observerArgs = <A>(
  ref: AnySpec,
  args: WireSchema<A>
): Effect.Effect<readonly A[], never, IIIWorker> =>
  Effect.gen(function* argsOfObservers() {
    const worker = yield* IIIWorker;
    const decode = Schema.decodeUnknownOption(args);
    return (worker.observerArgs?.(ref.id) ?? []).flatMap((given) =>
      Option.toArray(decode(given))
    );
  });

/** The filters of each observer of `ref`, a function this worker hosts, as `isObserved` knows them. */
export const observerFilters = (
  ref: FunctionRef
): Effect.Effect<readonly ObserverFilter[], never, IIIWorker> =>
  Effect.gen(function* filtersOfObservers() {
    const worker = yield* IIIWorker;
    return worker.observerFilters(functionId(ref));
  });
