import { AccessVerificationError } from "access/client";
import type { boundAccessClient } from "access/client";
import { Effect, Result as Attempt } from "effect";
import type { Redacted } from "effect";
import type { SqlClient } from "effect/sql";
import type { Turn } from "ledger/contracts";

import {
  isBlockedBeforeSend,
  refusalHeader,
  restsHeader,
  unsentHeader,
} from "../proxy/client.ts";
import type { proxyClient } from "../proxy/client.ts";
import { RoutingError } from "../routing/router.ts";
import type { Outcome, Principal, Router, Ticket } from "../routing/router.ts";
import { observeAnswer } from "./answer.ts";
import type { AnswerUsage } from "./answer.ts";
import type { openOutbox } from "./outbox.ts";
import type { Inference } from "./request.ts";
import { retryDelay } from "./retry.ts";
import { confirmFresh } from "./stream-guard.ts";
import type { Output, Refusal } from "./transport.ts";
import type { Fault } from "./unresolved.ts";
import { unavailableVerifier, verificationFailure } from "./verification.ts";

// Allow the sidecar's full probe budget and one second to deliver the rows.
export const inventoryDeadlineMs = 20_000 + 1000;
const verificationMs = 5000;

export const activeDispatches = () => {
  const live = new Map<string, Map<string, AbortController>>();
  const track = ({ account, id }: Ticket) => {
    const requests = live.get(account) ?? new Map<string, AbortController>();
    const controller = new AbortController();
    requests.set(id, controller);
    live.set(account, requests);
    return {
      signal: controller.signal,
      release: () => {
        requests.delete(id);
        if (requests.size === 0) {
          live.delete(account);
        }
      },
    };
  };
  const snapshot = (account: string) => {
    const tickets = [...(live.get(account)?.keys() ?? [])];
    return () => {
      for (const id of tickets) {
        live.get(account)?.get(id)?.abort();
      }
    };
  };
  return { track, snapshot };
};

export interface Services {
  readonly access: Pick<ReturnType<typeof boundAccessClient>, "verify">;
  readonly proxy: Pick<ReturnType<typeof proxyClient>, "dispatch"> & {
    readonly active?: ReturnType<typeof activeDispatches>;
    readonly completedPauses?: () => number | undefined;
  };
  readonly router: Router;
  readonly outbox: Pick<
    Effect.Success<ReturnType<typeof openOutbox>>,
    "begin" | "finish" | "refuse"
  >;
  readonly restored: Effect.Effect<boolean>;
  readonly check: Effect.Effect<void, unknown, SqlClient.SqlClient>;
  readonly run: <A, E>(
    task: Effect.Effect<A, E, SqlClient.SqlClient>,
    signal: AbortSignal
  ) => Promise<A>;
  // Stops this owner after a write it cannot resolve. Recovery belongs to
  // the next generation; nothing here retries or replays it.
  readonly fault: Fault;
  /** Told whose key was refused because its owner has too much running. */
  readonly ownRefusal?: (credential: string) => void;
  /** Told when a request begins that Access has let in. The answer is called
   * once it has its account, or ends without one: `vain` if the pool failed it. */
  readonly asked?: () => (vain?: boolean) => void;
  readonly stopped: () => boolean;
  /** A planned drain has begun: no new turn, but running ones go on. */
  readonly draining?: () => boolean;
  // Synchronous because a stalled owner can resume with buffered output
  // before the heartbeat gets a turn to notice a lost lease.
  readonly fresh: () => boolean;
  // A managed owner can pause work while a database-backed renewal is in
  // progress. This is always awaited outside a SQL transaction.
  readonly waitForConfirmation?: (signal: AbortSignal) => Promise<boolean>;
  readonly waitForNextConfirmation?: (signal: AbortSignal) => Promise<boolean>;
  readonly reserve: {
    readonly tokens: number;
    readonly micros: number;
    readonly basisPoints: number;
  };
}

interface Result {
  readonly outcome: Outcome;
  readonly status: Turn["status"];
  readonly failure?: Refusal;
  readonly usage?: AnswerUsage;
}

export const routingFailure = (error: RoutingError): Refusal => {
  if (error.inventory) {
    return { status: 503, code: "inventory_unavailable", retryAfterSeconds: 5 };
  }
  if (error === unavailableVerifier) {
    return { status: 503, code: "unavailable", retryAfterSeconds: 1 };
  }
  if (error.reason === "model_unavailable") {
    return { status: 404, code: "model_unavailable" };
  }
  if (error.reason === "capacity" || error.reason === "queue_full") {
    return {
      status: 429,
      code: error.ownLimit ? "rate_limited" : "capacity",
      retryAfterSeconds: error.retryAfterSeconds,
    };
  }
  if (
    error.reason === "denied" ||
    error.reason === "forbidden" ||
    error.reason === "rate_limited"
  ) {
    const { code, status } = verificationFailure(
      new AccessVerificationError(error.reason)
    );
    return { code, status };
  }
  return { status: 503, code: "unavailable" };
};

// Not one byte of the request went anywhere, and the pool will be away for a
// moment. The same wait as for unavailable inventory.
export const draining: Refusal = {
  status: 503,
  code: "unavailable",
  retryAfterSeconds: 5,
};

export const finalVerificationFailure = (error: RoutingError) =>
  error.reason === "denied" ||
  error.reason === "forbidden" ||
  error.reason === "rate_limited";

export const interrupted: Result = {
  status: "interrupted",
  outcome: { kind: "interrupted" },
  failure: { code: "upstream_failed", status: 502 },
};

// Only these explicit refusals prove the relay was never entered. An
// interrupted fiber or a lost response can still represent billable work.
export const unsent: Result = {
  status: "failed",
  outcome: { kind: "never_dispatched" },
  failure: { code: "unavailable", status: 503 },
};

const upstreamFailure = async (response: Response): Promise<Result> => {
  await response.body?.cancel();
  if (response.status === 429) {
    // Zero, or a date that has passed, still means: not right now.
    const retryAfterSeconds = Math.max(
      1,
      retryDelay(response.headers.get("retry-after"), Date.now())
    );
    // The caller hears how long the family is out. The account rests only until
    // a new reading shows that, and serves the other families again.
    const family = response.headers.get(restsHeader) === "family";
    return {
      status: "throttled",
      outcome: {
        kind: "rejected",
        retryAfterSeconds: family ? 1 : retryAfterSeconds,
      },
      failure: { code: "capacity", status: 429, retryAfterSeconds },
    };
  }
  return {
    ...interrupted,
    status: "failed",
    outcome: { kind: "interrupted", failed: true },
  };
};

// The sidecar sets this only on a refusal it makes before any provider byte.
// The account waits until a new reading, and no charge or throttle is recorded.
// No reading outlives a minute, so neither does the wait.
const quotaRefusal = (response: Response): Result | undefined => {
  if (
    response.status !== 503 ||
    response.headers.get(refusalHeader) !== "quota"
  ) {
    return;
  }
  const retryAfterSeconds = Math.min(
    60,
    Math.max(1, retryDelay(response.headers.get("retry-after"), Date.now()))
  );
  return {
    status: "denied",
    outcome: { kind: "rejected", retryAfterSeconds, unsent: true },
    failure: { code: "unavailable", status: 503, retryAfterSeconds },
  };
};

// The proxy answers this only while the request had not left it and no longer
// could. Any other answer may stand for billable work. A last resort is no
// ordinary choice to repeat, so it is released and not moved.
const unsentRefusal = (
  response: Response,
  lastResort: boolean
): Result | undefined =>
  response.status === 503 && response.headers.get(unsentHeader) === "1"
    ? {
        status: "failed",
        outcome: {
          kind: "never_dispatched",
          ...(!lastResort && { refused: true }),
        },
        failure: { code: "unavailable", status: 503, retryAfterSeconds: 1 },
      }
    : undefined;

const resultFor = (usage: AnswerUsage): Result => {
  if (usage.failed) {
    return { ...interrupted, status: "failed", usage };
  }
  const actual: Readonly<Record<string, number>> =
    usage.input !== null && usage.output !== null
      ? { requests: 1, tokens: usage.input + usage.output }
      : { requests: 1 };
  return { usage, status: "ok", outcome: { kind: "completed", actual } };
};

// Set the moment a provider request may leave. Until then an attempt is
// known unsent, whatever stopped it.
interface Sending {
  started: boolean;
}

// A send blocked before its first byte and the sidecar's own refusal are both
// known unsent, whatever ends this attempt afterwards.
const firstAnswer = async (
  dispatch: () => Promise<Response>,
  sending: Sending,
  lastResort: boolean
): Promise<Response | Result> => {
  let response: Response;
  try {
    response = await dispatch();
  } catch (error) {
    if (!isBlockedBeforeSend(error)) {
      throw error;
    }
    sending.started = false;
    return unsent;
  }
  const refused = quotaRefusal(response) ?? unsentRefusal(response, lastResort);
  if (refused) {
    sending.started = false;
    try {
      await response.body?.cancel();
    } catch {
      // The refusal is known already, however its connection ends.
    }
  }
  return refused ?? response;
};

// Consume at most the current chunk during a pause. The parser and socket
// still check synchronously before each write, including WebSocket events.
const beforeUse = async (
  services: Pick<Services, "fresh" | "waitForConfirmation">,
  output: Output,
  signal: AbortSignal
) => {
  await confirmFresh(services, signal);
  await output.waitForOutput?.(signal);
  signal.throwIfAborted();
};

const relay = async (
  services: Pick<Services, "proxy" | "fresh" | "waitForConfirmation">,
  ticket: Ticket,
  request: Inference,
  output: Output,
  signal: AbortSignal,
  sending: Sending,
  fallback: Redacted.Redacted | undefined,
  continuous: (() => boolean) | undefined
): Promise<Result> => {
  const start = performance.now();
  const { proxy, fresh } = services;
  // Encode first: a body that cannot be built has not been sent.
  const body = request.body(ticket.model);
  signal.throwIfAborted();
  if (!fresh()) {
    return unsent;
  }
  sending.started = true;
  const response = await firstAnswer(
    async () =>
      await proxy.dispatch(
        ticket,
        request.path,
        body,
        signal,
        fallback,
        continuous
      ),
    sending,
    fallback !== undefined
  );
  if (!(response instanceof Response)) {
    return response;
  }
  signal.throwIfAborted();
  const media = response.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  const streamed = media === "text/event-stream";
  if (
    response.status !== 200 ||
    !response.body ||
    (!streamed &&
      (media !== "application/json" || output.sendEvent !== undefined))
  ) {
    return await upstreamFailure(response);
  }
  const emit = output.sendEvent;
  const forward = (event: string) => {
    if (!fresh()) {
      throw new Error("Stale stream");
    }
    emit?.(event);
  };
  const reader = observeAnswer(
    request.path,
    streamed,
    start,
    emit ? forward : undefined
  );
  for await (const chunk of response.body) {
    if (services.waitForConfirmation) {
      await beforeUse(services, output, signal);
    }
    signal.throwIfAborted();
    if (!fresh() || !(chunk instanceof Uint8Array)) {
      return interrupted;
    }
    reader.feed(chunk, performance.now());
    if (output.write) {
      if (!fresh()) {
        return interrupted;
      }
      await output.write(chunk, streamed, signal);
    }
  }
  signal.throwIfAborted();
  if (services.waitForConfirmation) {
    await beforeUse(services, output, signal);
  }
  return fresh() ? resultFor(reader.done(performance.now())) : interrupted;
};

export type Verify = Effect.Effect<Principal, RoutingError>;

export const unavailable = () =>
  new RoutingError({ reason: "unavailable", retryAfterSeconds: 1 });

// A stopped owner starts no further lease read: the check refuses first.
// A read already started may finish; the checks after it still apply.
export const leaseCheck = (services: Services) =>
  Effect.suspend(() =>
    services.stopped() ? Effect.fail(unavailable()) : services.check
  );

// A completed suspension can be invisible to both freshness checks. A
// last-resort proof keeps the observation from before its first wait,
// across waits and repeated preflights. An ordinary attempt observes from
// the start of each preflight: after a suspension that ended within it, the
// same ticket is checked once more, and a second one sends nothing. Either
// guard also stops a send when one ends before the socket write.
const pauseWatch = (services: Pick<Services, "proxy">) => {
  const count = () => services.proxy.completedPauses?.();
  const first = count();
  const continuous = () => first !== undefined && first === count();
  let checked: number | undefined;
  let rechecked = false;
  return {
    start: () => {
      checked = count();
    },
    after: (proof: Redacted.Redacted | undefined) => {
      if (proof !== undefined) {
        return continuous() ? "proceed" : "stop";
      }
      if (checked === count()) {
        return "proceed";
      }
      if (rechecked) {
        return "stop";
      }
      rechecked = true;
      return "recheck";
    },
    guard: (proof: Redacted.Redacted | undefined) => {
      if (proof !== undefined) {
        return continuous;
      }
      const baseline = checked;
      return baseline === undefined ? undefined : () => baseline === count();
    },
  };
};

export const send = (
  services: Services,
  ticket: Ticket,
  requestedModel: string,
  verify: Verify,
  input: Inference,
  output: Output,
  sending: Sending
) => {
  const attempt = (drain?: AbortSignal) =>
    Effect.gen(function* dispatchAfterWait() {
      // The queue check predates the readiness wait. Verify Access again
      // before Routing reads the inventory and locks the original hold.
      const preflight = leaseCheck(services).pipe(
        Effect.mapError(unavailable),
        // A stopped owner does not ask Access again before the relay.
        Effect.andThen(
          Effect.suspend(() =>
            services.stopped() ? Effect.fail(unavailable()) : verify
          )
        ),
        Effect.timeoutOrElse({
          duration: verificationMs,
          orElse: () => Effect.fail(unavailable()),
        }),
        // Nor does it read the inventory once Access has answered.
        Effect.flatMap((current) =>
          services.stopped()
            ? Effect.fail(unavailable())
            : services.router.checkDispatch(ticket, current, requestedModel)
        ),
        Effect.timeoutOrElse({
          duration: verificationMs + inventoryDeadlineMs,
          orElse: () => Effect.fail(unavailable()),
        })
      );
      const signals = drain ? [output.signal, drain] : [output.signal];
      const combined = (signal: AbortSignal) =>
        AbortSignal.any([...signals, signal]);
      const wait = Effect.tryPromise({
        try: async (signal) => {
          await beforeUse(services, output, combined(signal));
        },
        catch: () => unsent,
      });
      // Only preflight is repeatable. Once relay has a chance to send,
      // any ambiguous outcome belongs to this ticket's settlement.
      const watch = pauseWatch(services);
      let fallback: Redacted.Redacted | undefined;
      while (true) {
        if (services.waitForConfirmation) {
          yield* wait;
        }
        if (!(yield* services.restored)) {
          if (services.waitForConfirmation && !services.fresh()) {
            continue;
          }
          return unsent;
        }
        watch.start();
        const permit = yield* Effect.result(preflight);
        if (Attempt.isFailure(permit)) {
          if (
            services.waitForConfirmation &&
            !services.fresh() &&
            !finalVerificationFailure(permit.failure)
          ) {
            continue;
          }
          return {
            ...unsent,
            ...(permit.failure.inventory === "renewing" && {
              outcome: { kind: "never_dispatched", renewing: true } as const,
            }),
            status: permit.failure.accountLimit
              ? ("denied" as const)
              : unsent.status,
            failure: routingFailure(permit.failure),
          };
        }
        const step = watch.after(permit.success);
        if (services.stopped() || step === "stop") {
          return unsent;
        }
        if (step === "recheck") {
          continue;
        }
        if (!services.waitForConfirmation || services.fresh()) {
          fallback = permit.success;
          break;
        }
      }
      const guard = watch.guard(fallback);
      return yield* Effect.tryPromise({
        try: async (signal) => {
          const result = await relay(
            services,
            ticket,
            input,
            output,
            combined(signal),
            sending,
            fallback,
            guard
          );
          return drain?.aborted === true && sending.started
            ? interrupted
            : result;
        },
        catch: () => (sending.started ? interrupted : unsent),
      });
    });
  return Effect.acquireUseRelease(
    Effect.sync(() => services.proxy.active?.track(ticket)),
    (dispatch) => attempt(dispatch?.signal),
    (dispatch) => Effect.sync(() => dispatch?.release())
  );
};
