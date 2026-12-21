import { AccessVerificationError } from "access/client";
import type { boundAccessClient } from "access/client";
import { Effect, Result as Attempt } from "effect";
import type { SqlClient } from "effect/sql";
import type { Turn } from "ledger/contracts";

import type { proxyClient } from "../proxy/client.ts";
import { RoutingError } from "../routing/router.ts";
import type { Outcome, Principal, Router, Ticket } from "../routing/router.ts";
import { observeAnswer } from "./answer.ts";
import type { AnswerUsage } from "./answer.ts";
import type { openOutbox } from "./outbox.ts";
import type { Inference } from "./request.ts";
import { retryDelay } from "./retry.ts";
import type { Output, Refusal } from "./transport.ts";
import type { Fault } from "./unresolved.ts";
import { verificationFailure } from "./verification.ts";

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
  };
  readonly router: Router;
  readonly outbox: Pick<
    Effect.Success<ReturnType<typeof openOutbox>>,
    "begin" | "finish"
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
  readonly stopped: () => boolean;
  // Synchronous because a stalled owner can resume with buffered output
  // before the heartbeat gets a turn to notice a lost lease.
  readonly fresh: () => boolean;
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
  if (error.reason === "model_unavailable") {
    return { status: 404, code: "model_unavailable" };
  }
  if (error.reason === "capacity" || error.reason === "queue_full") {
    return {
      status: 429,
      code: "capacity",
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

export const interrupted: Result = {
  status: "interrupted",
  outcome: { kind: "interrupted" },
  failure: { code: "upstream_failed", status: 502 },
};

// Only these explicit refusals prove the relay was never entered. An
// interrupted fiber or a lost response can still represent billable work.
export const unsent: Result = {
  status: "denied",
  outcome: { kind: "never_dispatched" },
  failure: { code: "unavailable", status: 503 },
};

const upstreamFailure = async (response: Response): Promise<Result> => {
  await response.body?.cancel();
  if (response.status === 429) {
    const retryAfterSeconds = retryDelay(
      response.headers.get("retry-after"),
      Date.now()
    );
    return {
      status: "throttled",
      outcome: { kind: "rejected", retryAfterSeconds },
      failure: { code: "capacity", status: 429, retryAfterSeconds },
    };
  }
  return { ...interrupted, status: "failed" };
};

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

const relay = async (
  { proxy, fresh }: Pick<Services, "proxy" | "fresh">,
  ticket: Ticket,
  request: Inference,
  output: Output,
  signal: AbortSignal,
  sending: Sending
): Promise<Result> => {
  const start = performance.now();
  // Encode first: a body that cannot be built has not been sent.
  const body = request.body(ticket.model);
  signal.throwIfAborted();
  if (!fresh()) {
    return unsent;
  }
  sending.started = true;
  const response = await proxy.dispatch(ticket, request.path, body, signal);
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
      if (!(yield* services.restored)) {
        return unsent;
      }
      // The queue check predates the readiness wait. Verify Access again
      // before Routing reads the inventory and locks the original hold.
      const permit = yield* Effect.result(
        leaseCheck(services).pipe(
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
        )
      );
      if (Attempt.isFailure(permit)) {
        return { ...unsent, failure: routingFailure(permit.failure) };
      }
      // A stopped owner sends nothing more, even for an admission that
      // committed after its fault.
      if (services.stopped()) {
        return unsent;
      }
      return yield* Effect.tryPromise({
        try: async (signal) => {
          const signals = [signal, output.signal];
          if (drain) {
            signals.push(drain);
          }
          const result = await relay(
            services,
            ticket,
            input,
            output,
            AbortSignal.any(signals),
            sending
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
