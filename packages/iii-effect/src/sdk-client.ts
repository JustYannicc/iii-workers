// The IIIWorker service over the iii SDK client: the only file that talks to the SDK's calls,
// registrations and observers.
import { AsyncLocalStorage } from "node:async_hooks";

import { context as otelContext, propagation, trace } from "@opentelemetry/api";
import { Cause, Clock, Duration, Effect, Queue, Stream } from "effect";
import { CallAction, ObserveRejection } from "iii-sdk";

import {
  ANSWERED_WITHIN,
  callerDirectory,
  DEFAULT_NAMESPACE,
} from "./caller-directory.ts";
import type { CallerDirectory } from "./caller-directory.ts";
import { workerIdOf } from "./connection-name.ts";
import type { NameGate } from "./connection-name.ts";
import { codeOf, messageOf } from "./errors.ts";
import { namingFailures } from "./execute-span.ts";
import { CallFailed, ObserveFailed, WorkerStopped } from "./failures.ts";
import { CurrentInvocation } from "./service.ts";
import type {
  IIIWorker,
  Invocation,
  ObserveOptions,
  ObserverAsked,
  ObserverFilter,
  ObserverRefusal,
  ObserverState,
  ObserveSource,
  Registration,
} from "./service.ts";

/** An observer as the SDK shows it to the worker that hosts what it observes. */
interface HostedObserver {
  readonly args?: ObserverAsked;
  readonly filters: ObserverFilter;
  /** Resolves once the observer is active; rejects when it is refused first. */
  readonly accepted: () => Promise<void>;
  readonly reject: (code: string, message: string) => void;
}

/** The part of the SDK client this package uses; `IIIClient` satisfies it. */
export interface SdkClient {
  readonly registerFunction: (
    id: string,
    handler: (payload: unknown, metadata?: unknown) => Promise<unknown>,
    options: Registration
  ) => { readonly unregister: () => void };
  readonly call: (request: {
    function_id: string;
    payload: unknown;
    timeoutMs?: number;
    metadata?: unknown;
    namespace?: string;
    dispatch?: "auto" | "remote";
    action?: { type: "enqueue"; queue: string } | { type: "void" };
  }) => Promise<unknown>;
  readonly observe: (
    source: {
      function_id: string;
      namespace?: string;
      args?: Record<string, unknown>;
      filters?: Record<string, unknown>;
      capture?: ("input" | "output" | "error" | "caller" | "metadata")[];
    },
    target: string,
    options?: {
      id?: string;
      max_fires?: number;
      expires_in_ms?: number;
      max_in_flight?: number;
      metadata?: Record<string, unknown>;
    }
  ) => {
    readonly state: ObserverState;
    readonly reason?: { readonly code: string; readonly message: string };
    readonly ready: () => Promise<void>;
    readonly onStateChange: (
      listener: (
        state: ObserverState,
        reason?: { readonly code: string; readonly message: string }
      ) => void
    ) => () => void;
    readonly dispose: () => Promise<void>;
  };
  readonly currentInvocation: () =>
    | {
        function_id: string;
        invocation_id: string;
        caller?: {
          worker_id?: string;
          worker_name?: string;
          function_id?: string;
          invocation_id?: string;
        };
        activation?: { observer_id?: string };
      }
    | undefined;
  readonly isObserved: (functionId: string) => boolean;
  readonly observers: (functionId: string) => readonly HostedObserver[];
  readonly onObserverAdded: (
    functionId: string,
    hook: (observer: HostedObserver) => void
  ) => void;
  /** Which observers of a function get a call of it: every one, unless this is set. */
  readonly onObservationMatch?: (
    functionId: string,
    wants: (
      observer: { readonly args: ObserverAsked },
      call: { readonly input?: unknown }
    ) => boolean
  ) => void;
  readonly getFatalError: () => Error | undefined;
  readonly getConnectionState: () => string;
  readonly shutdown: () => Promise<void>;
}

const carriedAlong = (): Readonly<Record<string, string>> | undefined => {
  const entries = propagation.getBaggage(otelContext.active())?.getAllEntries();
  return entries === undefined
    ? undefined
    : Object.fromEntries(entries.map(([key, { value }]) => [key, value]));
};

/** The invocation the SDK is running, with a way back into its async context. */
const invocationOf = (
  client: SdkClient,
  metadata: unknown,
  callers: CallerDirectory
): Invocation | undefined => {
  const current = client.currentInvocation();
  if (current === undefined) {
    return undefined;
  }
  const { caller, activation } = current;
  // Node's snapshot of every AsyncLocalStorage, the SDK's invocation among them.
  const snapshot = AsyncLocalStorage.snapshot();
  // A call the SDK runs in this process, or the engine sent back to it: no question to ask.
  const itself =
    caller?.worker_id !== undefined && caller.worker_id === workerIdOf(client);
  return {
    caller:
      caller === undefined
        ? undefined
        : {
            function: caller.function_id,
            invocation: caller.invocation_id,
            worker: caller.worker_name,
          },
    carried: carriedAlong(),
    connection: caller?.worker_id,
    functionId: current.function_id,
    invocationId: current.invocation_id,
    metadata: metadata ?? undefined,
    observer: activation?.observer_id,
    recognised: itself
      ? Effect.succeed("recognised")
      : callers.recognise(caller?.worker_id, caller?.worker_name),
    unnamed: callers.lookUp(caller?.worker_id),
    within: (f) => snapshot(f),
  };
};

const stripCode = (code: string, message: string): string =>
  message.startsWith(`${code}: `) ? message.slice(code.length + 2) : message;

/** `record` without its undefined fields, as the SDK's exact optional fields want it. */
const definedOnly = <T extends Record<string, unknown>>(
  record: T
): { [K in keyof T]?: Exclude<T[K], undefined> } =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the filter drops exactly the undefined values the type removes.
  Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined)
  ) as { [K in keyof T]?: Exclude<T[K], undefined> };

const ownCall = <T>(f: () => T) => f();

// The SDK's own call timeout when a call names none (`invocationTimeoutMs`, never set here).
const SDK_CALL_TIMEOUT = Duration.seconds(30);

/** Hands an observer's states to `queue`, and ends it once the observer is refused. */
const told =
  (queue: Queue.Enqueue<ObserverState, ObserveFailed>) =>
  (
    state: ObserverState,
    reason?: { readonly code: string; readonly message: string }
  ) => {
    if (state !== "error") {
      Queue.offerUnsafe(queue, state);
      return;
    }
    const failed = new ObserveFailed({
      code: reason?.code ?? "observe_failed",
      message: reason?.message ?? "the observer was refused",
    });
    Queue.failCauseUnsafe(queue, Cause.fail(failed));
  };

/** One observer of the SDK's, disposed when the scope closes. */
const observer = (
  client: SdkClient,
  source: ObserveSource,
  target: string,
  options: ObserveOptions
) =>
  Effect.acquireRelease(
    Effect.try({
      catch: (error) =>
        new ObserveFailed({ code: codeOf(error), message: messageOf(error) }),
      try: () =>
        client.observe(
          {
            function_id: source.function_id,
            ...definedOnly({
              args: source.args,
              capture:
                source.capture === undefined ? undefined : [...source.capture],
              filters: source.filters,
              namespace: source.namespace,
            }),
          },
          target,
          definedOnly({ ...options })
        ),
    }),
    (handle) =>
      Effect.promise(async () => {
        await handle.dispose();
      })
  );

/** Drops an observer that was refused after its hook let it in, once it is active. */
const dropIfRefused = async (
  added: HostedObserver,
  refusalNow: () => ObserverRefusal | undefined
) => {
  try {
    await added.accepted();
  } catch {
    // Refused already.
    return;
  }
  const since = refusalNow();
  if (since !== undefined) {
    added.reject(since.code, since.message);
  }
};

/**
 * Refusing the observers of functions this worker hosts, over the SDK's hook. The hook is set once
 * for a function and reads what stands when an observer comes: one set later would run again for
 * those there already, and the SDK warns of it.
 */
const observerGate = (client: SdkClient) => {
  const refusals = new Map<string, ObserverRefusal | undefined>();
  return (functionId: string, refusal: ObserverRefusal | undefined) => {
    const isHooked = refusals.has(functionId);
    refusals.set(functionId, refusal);
    if (!isHooked) {
      client.onObserverAdded(functionId, (added) => {
        const now = refusals.get(functionId);
        if (now !== undefined) {
          throw new ObserveRejection(now.code, now.message);
        }
        // Refused between here and its being active, it is in no list to be dropped from yet.
        void dropIfRefused(added, () => refusals.get(functionId));
      });
    }
    if (refusal !== undefined) {
      for (const active of client.observers(functionId)) {
        active.reject(refusal.code, refusal.message);
      }
    }
  };
};

interface ClientOptions {
  readonly name: string;
  readonly shutdownGrace: Duration.Duration;
  readonly reconnects: Stream.Stream<void>;
  /** Holds each outbound call until the engine knows the worker's name; none when absent. */
  readonly named?: NameGate | undefined;
  /** The namespace the worker is in; the engine's default when absent. */
  readonly namespace?: string | undefined;
  /** One more namespace a console's pages may call from; none when absent. */
  readonly pagesFrom?: string | undefined;
}

const serviceOver = (
  client: SdkClient,
  options: ClientOptions,
  callers: CallerDirectory,
  refuse: ReturnType<typeof observerGate>
): IIIWorker["Service"] => ({
  invoke: (request) =>
    Effect.gen(function* invokeOnEngine() {
      // The hold counts against the call's timeout: what is left of it goes to the SDK. A call
      // whose time ran out while held fails here and is never sent, so its callee never runs it.
      const limit = request.timeout ?? SDK_CALL_TIMEOUT;
      const heldFrom = yield* Clock.currentTimeMillis;
      const ready =
        options.named === undefined ? true : yield* options.named.ready(limit);
      const held = (yield* Clock.currentTimeMillis) - heldFrom;
      const left = Duration.toMillis(limit) - held;
      if (!ready || left <= 0) {
        return yield* new CallFailed({
          code: "TIMEOUT",
          functionId: request.functionId,
          message: `waited its whole timeout (${Duration.format(limit)}) for the engine to know this worker's name; the call was not sent`,
        });
      }
      const timeout =
        request.timeout === undefined && held === 0 ? undefined : left;
      // The invocation this call is made from, carried in the Effect context: the SDK names it
      // as the caller. Outside any invocation, the ambient async context decides.
      const from = yield* CurrentInvocation;
      const enter = from?.within ?? ownCall;
      return yield* Effect.tryPromise({
        catch: (error) => {
          const code = codeOf(error);
          return new CallFailed({
            code,
            functionId: request.functionId,
            message: stripCode(code, messageOf(error)),
          });
        },
        try: async () => {
          // The Effect span is the active OpenTelemetry context here, so the call joins its
          // trace; entering the invocation's context must not replace it with the SDK's span.
          const active = otelContext.active();
          return await enter(
            async () =>
              await otelContext.with(
                active,
                async () =>
                  await client.call({
                    function_id: request.functionId,
                    payload: request.payload,
                    ...definedOnly({
                      action:
                        request.action === undefined
                          ? undefined
                          : CallAction.Enqueue({ queue: request.action.queue }),
                      dispatch: request.dispatch,
                      metadata: request.metadata,
                      namespace: request.namespace,
                      timeoutMs: timeout,
                    }),
                  })
              )
          );
        },
      });
    }),
  isObserved: (functionId) => client.isObserved(functionId),
  observerFilters: (functionId) =>
    client.observers(functionId).map(({ filters }) => filters),
  observerArgs: (functionId) =>
    client.observers(functionId).map(({ args }) => args ?? {}),
  name: options.name,
  observe: (source: ObserveSource, target, observeOptions: ObserveOptions) =>
    Effect.gen(function* observe() {
      const handle = yield* observer(client, source, target, observeOptions);
      yield* Effect.tryPromise({
        catch: (error) =>
          new ObserveFailed({ code: codeOf(error), message: messageOf(error) }),
        try: async () => {
          await handle.ready();
        },
      });
    }),
  observerStates: (source, target) =>
    Stream.callback<ObserverState, ObserveFailed>((queue) =>
      Effect.gen(function* follow() {
        const handle = yield* observer(client, source, target, {});
        const say = told(queue);
        yield* Effect.acquireRelease(
          Effect.sync(() => handle.onStateChange(say)),
          (stop) => Effect.sync(stop)
        );
        say(handle.state, handle.reason);
      })
    ),
  reconnects: options.reconnects,
  refuseObservers: (functionId, refusal) =>
    Effect.sync(() => {
      refuse(functionId, refusal);
    }),
  register: (id, handler, { wants, ...registration }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        // Before the function is there, so that no observer is accepted without it.
        if (wants !== undefined) {
          client.onObservationMatch?.(id, ({ args }, { input }) =>
            wants({ args, input })
          );
        }
        return client.registerFunction(
          id,
          async (payload, metadata) => {
            // The SDK calls this inside the invocation's async context and its span.
            const executing = trace.getActiveSpan();
            const failedWith =
              executing === undefined ? undefined : namingFailures(executing);
            const span = executing?.spanContext();
            try {
              return await handler(payload, {
                invocation: invocationOf(client, metadata, callers),
                parent:
                  span === undefined
                    ? undefined
                    : {
                        sampled: span.traceFlags % 2 === 1,
                        spanId: span.spanId,
                        traceId: span.traceId,
                      },
              });
            } catch (error) {
              if (error instanceof Error) {
                failedWith?.(error);
              }
              throw error;
            }
          },
          registration
        );
      }),
      (ref) =>
        Effect.sync(() => {
          ref.unregister();
        })
    ).pipe(Effect.asVoid),
  shutdownGrace: options.shutdownGrace,
});

/** The IIIWorker service over an SDK client. */
export const fromClient = (
  client: SdkClient,
  options: ClientOptions
): IIIWorker["Service"] => {
  // The directory asks through the worker it is for, so its questions wait for the name too.
  const callers = callerDirectory(
    (functionId, payload) =>
      worker.invoke({
        dispatch: "remote",
        functionId,
        metadata: undefined,
        namespace: undefined,
        payload,
        timeout: ANSWERED_WITHIN,
      }),
    options.namespace ?? DEFAULT_NAMESPACE,
    options.pagesFrom
  );
  const worker = serviceOver(client, options, callers, observerGate(client));
  return worker;
};

const WORKER_NAMESPACE_CONFLICT = "WORKER_NAMESPACE_CONFLICT";

/**
 * Whether the engine refused the worker. The SDK retries a lost connection forever (the package
 * never limits its retries), so a refusal is the only way the connection ends for good. The SDK
 * treats a refusal code it does not know as fatal too: after an engine update adds one, every
 * worker on the old SDK exits 1 and its supervisor restarts it until the SDK is upgraded.
 */
export const stoppedOf = (client: SdkClient): WorkerStopped | undefined => {
  const fatal = client.getFatalError();
  if (fatal === undefined) {
    return undefined;
  }
  const code = codeOf(fatal);
  const message = stripCode(code, messageOf(fatal));
  return new WorkerStopped({
    code,
    message:
      code === WORKER_NAMESPACE_CONFLICT
        ? message
        : `the engine refused the worker with ${code}, which this SDK does not know; upgrade iii-sdk to the engine's version (${message})`,
  });
};

/** Send a call without waiting for an answer, as the wide-event drain sends `engine::log::*`. */
export type CallVoid = (functionId: string, payload: unknown) => Promise<void>;

export const callVoid =
  (client: SdkClient): CallVoid =>
  async (functionId, payload) => {
    await client.call({
      action: { type: "void" },
      function_id: functionId,
      payload,
    });
  };
