// The worker as Effect code sees it: offer functions, send calls, observe. `layer` implements it
// over the iii SDK, `testLayer` in memory. Nothing here names an SDK type.
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import { constUndefined, constVoid } from "effect/Function";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

import type { Caller, Recognition } from "./caller-directory.ts";
import type { ObservedCall } from "./contract.ts";
import type { CallFailed, ObserveFailed, WorkerStopped } from "./failures.ts";

/** The invocation being handled, as the engine reported it. */
export interface Invocation {
  readonly functionId: string;
  readonly invocationId: string;
  /**
   * Runs `f` in the invocation's own async context, so a call the SDK sends from it names this
   * invocation as its caller even when the Effect running it was launched from somewhere else
   * (a callback with a captured context, a runtime made in the handler).
   */
  readonly within: (<T>(f: () => T) => T) | undefined;
  readonly caller:
    | {
        readonly worker: string | undefined;
        readonly function: string | undefined;
        readonly invocation: string | undefined;
      }
    | undefined;
  /**
   * The engine's id of the connection the call came from, new at every reconnect. Of a call
   * through an observer it is the host's: decide by `callerConnection`, which leaves that out.
   * Beside `caller`, not in it, since a wide event carries `caller` whole.
   */
  readonly connection?: string | undefined;
  /**
   * What the caller's connection is to this worker, as the engine has it: the worker
   * `caller.worker` names in this worker's namespace, or not. Asked when it is run, once per
   * connection. `callerName` and `callerIs` read it. Absent, the caller is not recognised.
   */
  readonly recognised?: Effect.Effect<Recognition> | undefined;
  /**
   * Who called, for a call the engine names no caller of: looked up by the connection the engine
   * says it came from, never by anything in the payload. Absent, nobody did.
   */
  readonly unnamed?: Effect.Effect<Caller> | undefined;
  /** The observer whose activation this invocation is (a cron tick, a queue or HTTP delivery). */
  readonly observer?: string | undefined;
  /**
   * What the call carries along from whoever began the chain it is in (OpenTelemetry's baggage), such as
   * `iii.session.id` of the chat whose turn it comes from. Anybody on the way can write it: it may
   * only ever refuse something, never allow it. Absent says nothing.
   */
  readonly carried?: Readonly<Record<string, string>> | undefined;
  /** The per-call metadata the caller attached beside the payload (any JSON), as sent. */
  readonly metadata?: unknown;
  /**
   * The call's input as it arrived, before the contract decoded it (decoding may add defaults):
   * what a hook in front of the call, such as approval-gate, saw.
   */
  readonly payload?: unknown;
}

/** What arrives with each call of a function this worker offers. */
export interface IncomingCall {
  readonly invocation: Invocation | undefined;
  /** The span the call arrived in, which the invocation's span continues. */
  readonly parent:
    | {
        readonly traceId: string;
        readonly spanId: string;
        readonly sampled: boolean;
      }
    | undefined;
}

export type Handler = (
  payload: unknown,
  call: IncomingCall
) => Promise<unknown>;

/** What the engine shows for a function. */
export interface Registration {
  readonly description: string;
  readonly request_format: Record<string, unknown>;
  readonly response_format: Record<string, unknown>;
  /** Only this worker may call the function; others observe it. */
  readonly private?: boolean;
  /** `false`: nobody may observe the function. Sent only when `false`. */
  readonly observable?: boolean;
  /** What an observer of the function may ask for. Without it an observer gives no args. */
  readonly args_format?: Registration["request_format"];
  /** Whether an observer that asked for this wants this call. Stays in the worker. */
  readonly wants?: (observed: ObservedCall) => boolean;
  /** Free-form metadata the engine stores and lists with the function (`ui`, `internal`, …). */
  readonly metadata?: Record<string, unknown>;
}

export interface Request {
  readonly functionId: string;
  readonly payload: unknown;
  readonly timeout: Duration.Duration | undefined;
  /** Any JSON, handed to the callee beside the payload. */
  readonly metadata: unknown;
  /** The namespace to route to; the worker's own when absent. */
  readonly namespace: string | undefined;
  /** `remote` always goes through the engine, even for a function this worker hosts. */
  readonly dispatch: "auto" | "remote" | undefined;
  /** Queue the call and return its receipt instead of waiting for the handler. */
  readonly action?:
    | { readonly type: "enqueue"; readonly queue: string }
    | undefined;
}

/** What `observe` watches: calls of a function, set up by `args`, narrowed by `filters`, carrying what `capture` names. */
export interface ObserveSource {
  readonly function_id: string;
  readonly namespace?: string;
  /** For the worker hosting the function: what to set up, such as an HTTP route. */
  readonly args?: Record<string, unknown>;
  readonly filters?: Record<string, unknown>;
  readonly capture?: readonly (
    | "input"
    | "output"
    | "error"
    | "caller"
    | "metadata"
  )[];
}

/** What an observer asked for, as it gave it. */
export type ObserverAsked = NonNullable<ObserveSource["args"]>;

/** An observer's filters, as the engine normalized them: paths and `$` operators. */
export type ObserverFilter = NonNullable<ObserveSource["filters"]>;

/** Why a function takes no observers now, as whoever tries to observe it is told. */
export interface ObserverRefusal {
  /** Short and in capitals, such as `SWITCHED_OFF`: what code can go by. */
  readonly code: string;
  /** One sentence for a person: why, and what would change it. */
  readonly message: string;
}

/** How an observer behaves, as iii-sdk's `ObserverOptions` (iii 0.27). */
export interface ObserveOptions {
  /** A stable id; a random one when absent. */
  readonly id?: string;
  /** Disposed after this many activations. */
  readonly max_fires?: number;
  /** Disposed this many milliseconds after it is created. */
  readonly expires_in_ms?: number;
  /** Activations running at once; further ones queue, then drop. The engine's default is 64. */
  readonly max_in_flight?: number;
  /** Handed to the target with every activation. */
  readonly metadata?: Record<string, unknown>;
}

/** Where an observer stands: `pending` while no worker hosts what it observes. */
export type ObserverState =
  | "pending"
  | "active"
  | "suspended"
  | "error"
  | "disposed";

export class IIIWorker extends Context.Service<
  IIIWorker,
  {
    /** Registry name of the worker, such as `greeter`. */
    readonly name: string;
    /** Offer a function for as long as the scope lives. */
    readonly register: (
      id: string,
      handler: Handler,
      registration: Registration
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** Send a call; any failure comes back as `CallFailed` with iii's code and message as sent. */
    readonly invoke: (request: Request) => Effect.Effect<unknown, CallFailed>;
    /** How a client presents a call failure after decoding, including a local input refusal. */
    readonly presentFailure?: (failure: CallFailed) => CallFailed;
    /** Run `target` on every matching call of `source` while the scope lives. */
    readonly observe: (
      source: ObserveSource,
      target: string,
      options: ObserveOptions
    ) => Effect.Effect<void, ObserveFailed, Scope.Scope>;
    /**
     * Observe as `observe` does for as long as the stream runs, emitting each state the observer
     * goes through. Fails once it is refused, however late: the host is asked again each time it
     * comes back, and another version of it may answer differently.
     */
    readonly observerStates: (
      source: ObserveSource,
      target: string
    ) => Stream.Stream<ObserverState, ObserveFailed>;
    /**
     * Whether any observer, on any worker, is listening to a function this worker hosts, as the
     * engine last told this connection: false while the connection is down, true again as soon
     * as the engine hands the observers back. Cheap: nothing is sent.
     */
    readonly isObserved: (functionId: string) => boolean;
    /**
     * The filters of each observer of a function this worker hosts, as `isObserved` knows them: to
     * tell which of several things under one event somebody listens for.
     */
    readonly observerFilters: (functionId: string) => readonly ObserverFilter[];
    /**
     * Refuses every observer of a function this worker hosts, those active now included, until it
     * is called again without a refusal. What was refused stays so: it is not taken back then.
     */
    readonly refuseObservers: (
      functionId: string,
      refusal: ObserverRefusal | undefined
    ) => Effect.Effect<void>;
    /**
     * The args of each observer of a function this worker hosts, as `isObserved` knows them. Missing
     * where nobody can observe the worker, as in a page.
     */
    readonly observerArgs?: (functionId: string) => readonly unknown[];
    /** Emits each time the connection to the engine is back after it was lost. */
    readonly reconnects: Stream.Stream<void>;
    /** How long `serve` lets running invocations finish at shutdown before interrupting them. */
    readonly shutdownGrace: Duration.Duration;
  }
>()("iii-effect/IIIWorker") {}

/** The invocation being handled, while its handler runs. */
export const CurrentInvocation = Context.Reference<Invocation | undefined>(
  "iii-effect/CurrentInvocation",
  { defaultValue: constUndefined }
);

/** Told when the connection is gone for good; `runMain` ends the process with it. */
export const OnWorkerStopped = Context.Reference<
  (stopped: WorkerStopped) => void
>("iii-effect/OnWorkerStopped", { defaultValue: () => constVoid });

/**
 * Fields every invocation's wide event gets while they are defined, such as `settings.defaults`
 * while a worker runs on its defaults. A layer under `serve` provides it.
 */
export const InvocationNotes = Context.Reference<
  () => Record<string, unknown> | undefined
>("iii-effect/InvocationNotes", { defaultValue: () => constUndefined });
