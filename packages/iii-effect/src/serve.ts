// Functions served from Effect handlers: each call is decoded, run in its own scope as one wide
// event in the caller's trace, encoded, and answered; failures leave through `wireError` only.
import {
  Cause,
  Effect,
  ErrorReporter,
  Exit,
  Layer,
  Option,
  Tracer,
} from "effect";
import type { Scope } from "effect";
import type { RequestLogger } from "evlog";
import { EvlogLogger, set } from "evlog/effect";

import { keysGuarded } from "./backslash-keys.ts";
import { CallAgain } from "./call.ts";
import { appOnlyGuard, callerFirst } from "./caller.ts";
import { untilStarted } from "./calls-again.ts";
import { registration } from "./contract.ts";
import type { AnySpec, FunctionSpec } from "./contract.ts";
import { engineName } from "./engine-name.ts";
import { isTraceId } from "./event-record.ts";
import { failureDetail, isFailureDetailId } from "./failure-detail-contract.ts";
import {
  failureCallerOf,
  makeFailureDetailStore,
  readFailureDetail,
} from "./failure-details.ts";
import type { FailureDetailStore } from "./failure-details.ts";
import { failureWireModeAtStart } from "./failure-wire-mode.ts";
import { CallFailed } from "./failures.ts";
import { functionFacts } from "./function-facts.ts";
import { admission, Guarding, GuardVerdict } from "./guard.ts";
import type { GuardDecision } from "./guard.ts";
import { checkOwnership } from "./ownership.ts";
import {
  checkRefusingHandler,
  noteChecked,
  unchecked,
} from "./refusing-mark.ts";
import { reportFailure, safeErrorReporters } from "./report.ts";
import { makeRunning } from "./running.ts";
import { CurrentInvocation, IIIWorker, InvocationNotes } from "./service.ts";
import type { IncomingCall } from "./service.ts";
import { Activity } from "./settings-status.ts";
import { VIEW_MIME } from "./view-spec.ts";
import type { ViewOptions } from "./view-spec.ts";
import {
  checkViewFiles,
  NoSuchView,
  readViewFile,
  viewMetadata,
  viewReader,
  viewResourceMeta,
  viewsOf,
  ViewFiles,
  withViewClient,
} from "./view.ts";
import { asUnit, asWideEvent } from "./wide-event.ts";
import {
  decodeInput,
  encodeOutput,
  encodedDeclaredFailure,
  wireError,
} from "./wire.ts";
import type { WireErrorOptions } from "./wire.ts";

interface FailureDetailState {
  readonly store: FailureDetailStore;
}

interface FailureDetailRegistration {
  readonly first: boolean;
  readonly state: FailureDetailState;
}

const failureDetailStates = new WeakMap<
  IIIWorker["Service"],
  FailureDetailState
>();

const failureDetailState = (
  worker: IIIWorker["Service"]
): Effect.Effect<FailureDetailRegistration> =>
  Effect.gen(function* failureDetailStateForWorker() {
    const existing = failureDetailStates.get(worker);
    if (existing !== undefined) {
      return { first: false, state: existing };
    }
    const state = { store: yield* makeFailureDetailStore() };
    const shared = failureDetailStates.get(worker);
    if (shared !== undefined) {
      yield* state.store.clear;
      return { first: false, state: shared };
    }
    failureDetailStates.set(worker, state);
    return { first: true, state };
  });

// On a runtime that fails the key self-test every function says so in its metadata, so a
// listing of the engine's functions shows which workers run guarded; and so does whatever a
// package the worker runs says about the process (function-facts.ts).
type Metadata = Parameters<typeof registration>[1];
const withProcessFacts = (metadata: Metadata): Metadata => {
  const facts = functionFacts();
  const guard = keysGuarded() ? { keys_guarded: true } : undefined;
  if (Object.keys(facts).length === 0 && guard === undefined) {
    return metadata;
  }
  return { ...metadata, ...facts, ...guard };
};

/**
 * Runs after the input decoded and before the handler: may refuse the call by failing, and
 * answers the verdict the handler sees as `GuardVerdict` (`undefined` when nothing was asked).
 */
export type Guard = (
  input: unknown
) => Effect.Effect<GuardDecision | undefined, unknown, EvlogLogger>;

/** What `serve` needs of an implementation, whatever its types. */
export interface Servable<R> {
  readonly spec: AnySpec;
  /** Decode the payload, pass it to `guard`, run the handler, encode its result: `serve`'s business. */
  readonly run: (
    payload: unknown,
    guard: Guard
  ) => Effect.Effect<unknown, unknown, R | EvlogLogger>;
}

/** A function's contract with its handler, ready to be served or tested. */
export interface Implementation<I, O, E, R> extends Servable<R> {
  readonly spec: FunctionSpec<I, O, E>;
  readonly handler: (input: I) => Effect.Effect<O, E, R>;
}

/** Whether a function acts in a person's name: every mark but the worker's own things. */
const actsForAPerson = ({ onBehalf }: AnySpec): boolean =>
  onBehalf !== undefined && onBehalf !== "nobody_else";

/**
 * Pair a contract with its handler. Input arrives decoded; the result is encoded for the wire.
 * The handler must return the contract's output and may fail only with the contract's `error`:
 * anything else does not compile. It may acquire resources (`Scope`), released when the
 * invocation ends. A contract that says `refuses` takes person-approval's `refusing` for it and
 * nothing else: any other handler throws here.
 */
export const implement = <I, O, E, R>(
  spec: FunctionSpec<I, O, E>,
  handler: (input: I) => Effect.Effect<NoInfer<O>, NoInfer<E>, R>
): Implementation<I, O, E, R> => {
  checkRefusingHandler(spec, handler);
  return noteChecked({
    handler,
    run: (payload, guard) =>
      decodeInput(spec, payload).pipe(
        // Provided on every call, `undefined` included, so a handler never sees a verdict that
        // was not this call's.
        Effect.flatMap((input) =>
          Effect.flatMap(guard(input), (verdict) =>
            Effect.provideService(handler(input), GuardVerdict, verdict).pipe(
              Effect.provideService(
                CallAgain,
                actsForAPerson(spec) ? untilStarted : undefined
              )
            )
          )
        ),
        Effect.flatMap((output) => encodeOutput(spec, output))
      ),
    spec,
  });
};

/** The services the handlers of `T` need from outside one invocation. */
export type ServicesOf<T> =
  T extends Servable<infer R> ? Exclude<R, EvlogLogger | Scope.Scope> : never;

// One `<worker>::ui-read` per worker: a second `serve` with views in the same worker would fight it.
const readers = new Set<string>();
const claimReader = (worker: string) =>
  Effect.acquireRelease(
    Effect.suspend(() =>
      readers.has(worker)
        ? Effect.die(
            new Error(
              `${worker} serves views from two serve calls: serve every function that has a view in one`
            )
          )
        : Effect.sync(() => readers.add(worker))
    ),
    () => Effect.sync(() => readers.delete(worker))
  );

/**
 * `<worker>::ui-read`: each view's HTML by its `ui://` address, with the helper script first in
 * its head. Read again on every call, so an edited view shows on its next open.
 */
const viewReading = (worker: string, views: ReadonlyMap<string, ViewOptions>) =>
  Effect.gen(function* serveViews() {
    yield* checkViewFiles(views);
    yield* claimReader(worker);
    const { directory } = yield* ViewFiles;
    return implement(viewReader(worker), ({ uri }) =>
      Effect.gen(function* readView() {
        const log = yield* EvlogLogger;
        log.set({ view: { uri } });
        const view = views.get(uri);
        if (view === undefined) {
          return yield* new NoSuchView({ uri });
        }
        // Checked at start: a file gone since is the worker's fault, a defect, not the caller's.
        const html = yield* Effect.orDie(readViewFile(directory, view.name));
        const ui = viewResourceMeta(view);
        return {
          mimeType: VIEW_MIME,
          text: withViewClient(html),
          uri,
          ...(ui === undefined ? {} : { _meta: { ui } }),
        };
      })
    );
  });

/** Where an invocation's wide event is while it runs: the shutdown reads it if it never ends. */
interface EventCell {
  logger?: RequestLogger;
}

const inTrace = <A, E, R>(
  incoming: IncomingCall,
  program: Effect.Effect<A, E, R>
) =>
  incoming.parent === undefined
    ? program
    : Effect.withParentSpan(program, Tracer.externalSpan(incoming.parent));

/** One invocation: in its own scope, as one wide event, in the caller's trace. */
const invocation = (
  servable: Servable<unknown>,
  admitted: Guard,
  workerName: string,
  payload: unknown,
  incoming: IncomingCall,
  refused: boolean,
  notes: () => Record<string, unknown> | undefined,
  cell: EventCell
) => {
  // A call that arrives while the worker shuts down is answered as interrupted, with its event.
  const run = refused ? Effect.interrupt : servable.run(payload, admitted);
  const body = Effect.gen(function* withNotes() {
    cell.logger = yield* EvlogLogger;
    const fields = notes();
    if (fields !== undefined) {
      yield* set(fields);
    }
    return yield* run;
  });
  const program = body.pipe(
    Effect.scoped,
    asWideEvent({
      functionId: servable.spec.id,
      invocation: incoming.invocation,
      workerName,
    }),
    Effect.provideService(
      CurrentInvocation,
      incoming.invocation === undefined
        ? undefined
        : { ...incoming.invocation, payload }
    ),
    // Outside `CurrentInvocation`, so a reporter's fiber holds no payload; in the caller's trace.
    reportFailure(servable.spec.id)
  );
  const reporting = Effect.gen(function* safeReporters() {
    const reporters = yield* ErrorReporter.CurrentErrorReporters;
    return yield* Effect.provideService(
      program,
      ErrorReporter.CurrentErrorReporters,
      safeErrorReporters(servable.spec.id, reporters)
    );
  });
  return inTrace(incoming, reporting);
};

/**
 * The event of an invocation the worker stopped waiting for at shutdown: what it had recorded,
 * `outcome: "interrupted"` at warn and `iii.abandoned`. Its own event is dropped, should it end.
 */
const abandonedEvent = (
  servable: Servable<unknown>,
  incoming: IncomingCall,
  cell: EventCell
) =>
  Effect.suspend(() => {
    const { action, traceId, spanId, parentSpanId, ...recorded } =
      cell.logger?.getContext() ?? {};
    cell.logger?.discard();
    const iii =
      typeof recorded.iii === "object" && recorded.iii !== null
        ? recorded.iii
        : {};
    return inTrace(
      incoming,
      Effect.interrupt.pipe(
        asUnit(servable.spec.id, {
          ...recorded,
          iii: { ...iii, abandoned: true },
        })
      )
    );
  }).pipe(Effect.exit, Effect.asVoid);

/**
 * Register the functions on the worker for as long as the layer lives; one whose contract says
 * `refuses` must be what `implement` returned around `refusing`, or the layer fails. A typed
 * failure, invalid input, a defect or an interruption fails the call through one path, and each
 * call is one wide event. On close the functions are unregistered first, running invocations get the
 * worker's `shutdownGrace` to finish, then they are interrupted; one second later the worker
 * stops waiting (see README, Shutdown).
 */
export function serve<const Impls extends readonly Servable<unknown>[]>(
  ...implementations: Impls
): Layer.Layer<never, never, IIIWorker | ServicesOf<Impls[number]>>;
// The signature above is the contract: each handler's requirements, joined. TypeScript cannot
// follow a union through the loop below, so the body works on `unknown`.
export function serve(
  ...implementations: readonly Servable<unknown>[]
): Layer.Layer<never, never, unknown> {
  return Layer.effectDiscard(
    Effect.gen(function* serveFunctions() {
      const worker = yield* IIIWorker;
      const wireMode = failureWireModeAtStart();
      const reservedFailureDetailId = implementations.find((each) =>
        isFailureDetailId(each.spec.id)
      )?.spec.id;
      if (reservedFailureDetailId !== undefined) {
        return yield* Effect.die(
          new Error(
            `The failure-detail route id is reserved by iii-effect: ${reservedFailureDetailId}`
          )
        );
      }
      const self = yield* engineName(worker);
      const notes = yield* InvocationNotes;
      const finished = yield* Activity;
      // Every call passes its guard between decoding and its handler, inside its invocation;
      // with no `guard()` provided the guard does nothing.
      const policy = yield* Guarding;
      const guardOf = (servable: Servable<unknown>): Guard => {
        if (servable.spec.id === `${worker.name}::failure-detail`) {
          // Its handler checks the engine-stamped invocation and one-shot reference itself.
          return () => Effect.succeed(undefined);
        }
        const appOnly = appOnlyGuard(servable.spec, self);
        const callers = () =>
          callerFirst(servable.spec).pipe(Effect.andThen(appOnly()));
        if (policy === undefined) {
          return () => callers().pipe(Effect.as(undefined));
        }
        const admit = admission(servable.spec, policy);
        return (input) =>
          callers().pipe(
            Effect.andThen(admit(input)),
            Effect.provideService(IIIWorker, worker)
          );
      };
      const context = yield* Effect.context<unknown>();
      const runFork = Effect.runForkWith(context);
      const runPromise = Effect.runPromiseWith(context);
      const failureDetails =
        wireMode === "redacted" ? yield* failureDetailState(worker) : undefined;
      if (failureDetails?.first === true) {
        // Added before the drain finalizer so active callers can fetch until draining ends.
        yield* Effect.addFinalizer(() =>
          failureDetails.state.store.clear.pipe(
            Effect.andThen(
              Effect.sync(() => {
                failureDetailStates.delete(worker);
              })
            )
          )
        );
      }
      // Finalizers run last-added first: refuse new calls, unregister, drain, then clear details.
      const running = makeRunning();
      yield* Effect.addFinalizer(() => running.drain(worker.shutdownGrace));
      const state = { closing: false };
      if (failureDetails?.first === true) {
        yield* Effect.forkScoped(failureDetails.state.store.expiration);
      }
      const handle = (servable: Servable<unknown>) => {
        const admitted = guardOf(servable);
        return async (
          payload: unknown,
          incoming: IncomingCall
        ): Promise<unknown> => {
          const cell: EventCell = {};
          const exit = await running.track(
            () =>
              runFork(
                invocation(
                  servable,
                  admitted,
                  self,
                  payload,
                  incoming,
                  state.closing,
                  notes,
                  cell
                )
              ),
            async () => {
              await runPromise(abandonedEvent(servable, incoming, cell));
            }
          );
          const { internal, private: hidden } = servable.spec;
          if (internal !== true && !hidden) {
            finished?.(servable.spec.id, Exit.isSuccess(exit));
          }
          if (Exit.isSuccess(exit)) {
            return exit.value;
          }
          const format = wireMode;
          const encodedFailure =
            format === "redacted" &&
            servable.spec.id !== `${worker.name}::failure-detail`
              ? encodedDeclaredFailure(servable.spec, exit.cause)
              : undefined;
          const failure = Cause.findErrorOption(exit.cause);
          const isRedactedFallback =
            Option.isSome(failure) &&
            failure.value instanceof CallFailed &&
            failure.value.code === "redacted_failure";
          const reference =
            encodedFailure === undefined ||
            isRedactedFallback ||
            failureDetails === undefined
              ? undefined
              : await runPromise(
                  failureDetails.state.store
                    .record(
                      encodedFailure,
                      failureCallerOf(incoming.invocation)
                    )
                    .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
                );
          const wireOptions: WireErrorOptions = { format };
          if (encodedFailure !== undefined) {
            wireOptions.encodedFailure = encodedFailure;
          }
          if (reference !== undefined) {
            wireOptions.reference = reference;
          }
          if (isTraceId(incoming.parent?.traceId)) {
            wireOptions.trace = incoming.parent.traceId;
          }
          throw wireError(servable.spec, exit.cause, wireOptions);
        };
      };
      // A `refuses` contract is served only as `implement` built it, around `refusing`.
      const failureDetailLive =
        failureDetails?.first === true
          ? implement(
              failureDetail(worker.name),
              readFailureDetail(failureDetails.state.store)
            )
          : undefined;
      const allImplementations =
        failureDetailLive === undefined
          ? implementations
          : [...implementations, failureDetailLive];
      const unbuilt = allImplementations.flatMap(
        (each) => unchecked(each) ?? []
      );
      if (unbuilt.length > 0) {
        return yield* Effect.die(new Error(unbuilt.join("; ")));
      }
      // A function with a view brings the worker's `ui-read`, hidden from the default listing.
      const { disagreeing, views } = viewsOf(
        allImplementations.map(({ spec }) => spec),
        worker.name
      );
      if (disagreeing.length > 0) {
        return yield* Effect.die(new Error(disagreeing.join("; ")));
      }
      const reader =
        views.size === 0 ? undefined : yield* viewReading(worker.name, views);
      const served: readonly Servable<unknown>[] =
        reader === undefined
          ? allImplementations
          : [...allImplementations, reader];
      for (const servable of served) {
        yield* worker.register(
          servable.spec.id,
          handle(servable),
          registration(
            servable.spec,
            withProcessFacts(
              servable === reader
                ? { internal: true }
                : viewMetadata(servable.spec, worker.name)
            )
          )
        );
      }
      yield* Effect.forkScoped(
        checkOwnership(
          worker,
          self,
          served.map(({ spec }) => spec.id)
        )
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          state.closing = true;
        })
      );
    })
  );
}
