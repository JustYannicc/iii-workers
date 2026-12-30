import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { AccessVerificationError } from "access/client";
import { Effect, Result as Attempt } from "effect";
import type { SqlClient } from "effect/sql";

import { outlast } from "../routing/outage.ts";
import { reselectable, RoutingError } from "../routing/router.ts";
import type { Outcome, Principal, Request, Ticket } from "../routing/router.ts";
import type { DirectoryEvidence } from "./contributions.ts";
import {
  draining,
  interrupted,
  leaseCheck,
  routingFailure,
  send,
  unavailable,
  unsent,
} from "./dispatch-attempt.ts";
import type { Services, Verify } from "./dispatch-attempt.ts";
import type { Inference } from "./request.ts";
import { confirmFresh, StaleOwnerError } from "./stream-guard.ts";
import type { DoorOptions, Output, Refusal } from "./transport.ts";
import { confirmed, UnconfirmedTurnError } from "./unconfirmed-turn.ts";
import { arm, close, persistence, phase, watched } from "./unresolved.ts";
import type { Phase } from "./unresolved.ts";
import {
  unavailableVerifier,
  verificationFailure,
  verifierUnavailable,
} from "./verification.ts";

// How far a retry got: its first settlement unknown, or committed.
interface RetryProgress {
  stage: "settling" | "settled";
}

// Keep witness evidence off the principal passed to routing. Only the exact
// object from the fresh admission check can retrieve its evidence.
const evidence = new WeakMap<Principal, DirectoryEvidence>();

const confirm = (services: Services, external?: AbortSignal) =>
  Effect.suspend(() => {
    if (!services.waitForConfirmation || services.fresh()) {
      return Effect.succeed(external?.aborted !== true);
    }
    return Effect.tryPromise({
      try: async (signal) => {
        await confirmFresh(
          services,
          external ? AbortSignal.any([signal, external]) : signal
        );
        return true;
      },
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false));
  });

const recordDenial = (
  services: Services,
  request: Request,
  queued: number,
  error: RoutingError
) => {
  if (error.reason !== "capacity" && error.reason !== "queue_full") {
    return Effect.void;
  }
  let writing = false;
  return Effect.gen(function* denied() {
    const { router, outbox } = services;
    const check = leaseCheck(services);
    if (!(yield* confirm(services, request.signal))) {
      return;
    }
    const principal = yield* request.verify;
    // A denied request only needs a label. Keep its shorter wait even
    // when it joins a longer read already in progress for admission.
    const target = yield* router
      .resolveAuthorized(
        principal,
        request.model,
        error.inventory ? "quota" : undefined
      )
      .pipe(Effect.timeout(10_000));
    // An owner stopped while the target was resolved opens no transaction.
    if (services.stopped()) {
      return yield* Effect.fail(unavailable());
    }
    if (!(yield* confirm(services, request.signal))) {
      return yield* Effect.fail(unavailable());
    }
    const id = randomUUID();
    // The denial's delivery may commit without this process knowing, as a
    // settlement may: it is watched the same way. Cut off before COMMIT, it is
    // written again under the same id.
    writing = true;
    yield* watched(
      services.fault,
      "settlement_deadline",
      "settlement_failed",
      (time) =>
        outlast(
          time,
          Effect.gen(function* writeDenial() {
            yield* check;
            // Checked after the lease check too, which can wait.
            if (services.stopped()) {
              return yield* Effect.fail(unavailable());
            }
            yield* outbox.begin(
              { ...target, id, peakStreams: 0 },
              principal.team,
              principal.caller,
              performance.now() - queued,
              evidence.get(principal)
            );
            // A fault while the delivery began rolls the denial back.
            if (services.stopped()) {
              return yield* Effect.fail(unavailable());
            }
            yield* error.accountLimit
              ? outbox.finish(id, "denied")
              : outbox.finish(id, "failed", "never_dispatched");
            yield* check;
            // A stop during the write or the last lease check rolls it back.
            if (services.stopped()) {
              return yield* Effect.fail(unavailable());
            }
          })
        )
    );
  }).pipe(
    // Missing labels cannot create usage. Never suggest retrying an uncertain write.
    Effect.catchCause(() =>
      writing && error.inventory
        ? Effect.fail(unavailable())
        : Effect.logWarning("denial_record_failed")
    )
  );
};

// A person's own limit says nothing about the pool or a provider, so it is no
// usage. It is only counted, and asks neither Access nor the database.
const denied = (
  services: Services,
  request: Request,
  queued: number,
  error: RoutingError
) =>
  error.ownLimit
    ? Effect.sync(() => services.ownRefusal?.(request.principal.credential))
    : recordDenial(services, request, queued, error);

type Attempted = Effect.Success<ReturnType<typeof send>>;

// A turn that never left cost nothing, and its delivery says so.
const unused = ({ outcome }: Attempted) =>
  outcome.kind === "never_dispatched" || "unsent" in outcome
    ? "never_dispatched"
    : undefined;

// The first account only renews its sign-in, or the proxy refused before the
// request left: it is back in a moment. What the other one lacks is then no
// answer to the caller, and nobody ran out.
const outweighs = (first: Attempted, second?: Refusal) =>
  ("renewing" in first.outcome || "refused" in first.outcome) &&
  (second?.code === "capacity" ||
    second?.code === "unavailable" ||
    second?.code === "inventory_unavailable");

// The other account can run out before its own send. No provider refused
// anything then, so the caller keeps the first answer and its wait.
const keepRefusal = (first: Attempted, second: Attempted): Attempted => {
  // After such a refusal, an answer to a request that was sent counts itself.
  const answered = "refused" in first.outcome && unused(second) === undefined;
  if (first.failure && !answered && outweighs(first, second.failure)) {
    const status = second.status === "denied" ? first.status : second.status;
    return { ...second, status, failure: first.failure };
  }
  return "unsent" in first.outcome &&
    first.failure !== undefined &&
    second.outcome.kind === "never_dispatched" &&
    second.failure?.code === "capacity"
    ? { ...second, failure: first.failure }
    : second;
};

// The proxy's own refusal of a used-up account arrives as unavailable.
const waitOf = (refused: Refusal | undefined) =>
  refused?.code === "capacity" || refused?.code === "unavailable"
    ? refused.retryAfterSeconds
    : undefined;

// Two accounts are out. The caller waits for the one that is back first.
const sooner = (
  refused: Refusal | undefined,
  back = Number.POSITIVE_INFINITY
) =>
  refused?.code === "capacity" && (refused.retryAfterSeconds ?? 0) > back
    ? { ...refused, retryAfterSeconds: back }
    : refused;

const dispatch = (
  services: Services,
  principal: Principal,
  verify: Verify,
  input: Inference,
  output: Output
) => {
  const { router, outbox, reserve, fault } = services;
  const check = leaseCheck(services);
  const queued = performance.now();
  // A stopped owner starts no check and passes none.
  const prepare = Effect.suspend(() =>
    services.stopped()
      ? Effect.fail(unavailable())
      : services.restored.pipe(
          Effect.flatMap((ok) =>
            ok && !services.stopped() ? Effect.void : Effect.fail(unavailable())
          )
        )
  );
  const request: Request = {
    prepare,
    // No paid dispatch policy is installed. Require quota before reservation.
    metered: false,
    signal: output.signal,
    principal,
    // A stopped owner admits nothing more, a retry's re-admission included,
    // and does not ask Access first.
    verify: Effect.suspend(() =>
      services.stopped()
        ? Effect.fail(unavailable())
        : verify.pipe(
            Effect.tap(() =>
              services.stopped() ? Effect.fail(unavailable()) : Effect.void
            )
          )
    ),
    model: input.model,
    sessionId: input.affinity,
    estimate: {
      requests: 1,
      tokens: input.bytes + reserve.tokens,
      micros: reserve.micros,
      basis_points: reserve.basisPoints,
    },
  };
  // Only the caller verified inside admission can witness this ticket.
  // Keep the binding local to this request, including a possible retry.
  const owners = new Map<string, string>();
  // Each possibly-writing phase has its own deadline and outcome. Once
  // begin is entered, admission may have committed whatever Routing answers,
  // a typed "unavailable" included. Only Routing's next try, made after a
  // database outage, can prove that it did not.
  // An owner stopped while admission waited writes nothing.
  const begin = (state: Phase) => (ticket: Ticket, verified: Principal) =>
    Effect.gen(function* beginAdmission() {
      if (services.stopped()) {
        return yield* Effect.fail(unavailable());
      }
      yield* arm(fault, state, "admission_deadline");
      owners.set(ticket.id, verified.caller);
      return yield* outbox.begin(
        ticket,
        verified.team,
        verified.caller,
        performance.now() - queued,
        evidence.get(verified)
      );
    });
  // A settlement that fails or never returns leaves a hold this owner
  // cannot resolve. A stopped owner still settles a ticket it admitted whose
  // outcome it knows, fenced by its generation; it starts no new work.
  const settle = (
    ticket: Ticket,
    outcome: Outcome,
    onFinish: Effect.Effect<void, unknown, SqlClient.SqlClient>
  ) =>
    Effect.gen(function* finishTicket() {
      if (!services.stopped() && !(yield* confirm(services))) {
        return yield* Effect.fail(unavailable());
      }
      return yield* watched(
        fault,
        "settlement_deadline",
        "settlement_failed",
        (time) => router.finish(ticket, outcome, onFinish, time)
      );
    });
  // Admission owns the durable interrupted placeholder. Settlement is
  // uninterruptible even when the client leaves or the runtime starts draining.
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* dispatchAttempt() {
      // An attempt that ends before its provider request could leave,
      // cancelled, interrupted or stopped, is known unsent. Once it may have
      // left, any interruption stays conservative.
      const attempt = (target: Ticket) =>
        Effect.suspend(() => {
          if (services.stopped()) {
            return Effect.succeed(unsent);
          }
          const sending = { started: false };
          return restore(
            send(
              services,
              target,
              request.model,
              verify,
              input,
              output,
              sending
            )
          ).pipe(
            Effect.catchCause(() =>
              Effect.succeed(sending.started ? interrupted : unsent)
            )
          );
        });
      const admission = phase();
      let ticket = yield* router
        .admit(request, begin(admission), persistence(admission))
        .pipe(
          Effect.tap(() => Effect.sync(() => output.decided?.())),
          close(fault, admission, "admission_unknown", () => admission.writing),
          Effect.mapError((error) =>
            error.inventory && (admission.writing || services.stopped())
              ? unavailable()
              : error
          ),
          Effect.tapError((error) =>
            admission.writing || output.signal.aborted
              ? Effect.void
              : denied(services, request, queued, error)
          )
        );
      let result = yield* attempt(ticket);
      let throttle: Refusal | undefined;
      if (
        reselectable(result.outcome) &&
        !output.signal.aborted &&
        (yield* confirm(services, output.signal)) &&
        services.fresh()
      ) {
        const previous = ticket;
        const first = result;
        const usage = unused(first);
        // A retry's outcome is unknown from its start until its first
        // settlement has committed: a failure before then, a refusal
        // included, stops this owner.
        const progress: RetryProgress = { stage: "settling" };
        const retry = phase();
        const readmission = phase();
        yield* arm(fault, retry, "retry_deadline");
        // Hold the first delivery until the new admission commits. A crash
        // before that leaves the first refusal recorded, never a missing call.
        const retried = yield* Effect.result(
          router
            .retry(
              previous,
              result.outcome,
              request,
              (next, verified) => {
                if (services.stopped()) {
                  // Stopped while the retry waited: write nothing more.
                  return Effect.fail(unavailable());
                }
                if (next.account === previous.account) {
                  return Effect.fail(
                    new RoutingError({
                      reason: "capacity",
                      retryAfterSeconds: 1,
                    })
                  );
                }
                // The new admission's first write is its own, so its
                // deadline starts before it.
                return arm(fault, readmission, "admission_deadline").pipe(
                  Effect.andThen(
                    outbox.finish(previous.id, first.status, usage, "retried")
                  ),
                  Effect.andThen(begin(readmission)(next, verified))
                );
              },
              outbox.finish(previous.id, first.status, usage, "reselecting"),
              // The first settlement has committed: its deadline ends here,
              // and the new admission runs on its own. A stopped owner does
              // not queue that admission.
              Effect.suspend(() => {
                progress.stage = "settled";
                retry.done = true;
                return services.stopped()
                  ? Effect.fail(unavailable())
                  : Effect.void;
              }),
              { settle: persistence(retry), admit: persistence(readmission) }
            )
            .pipe(
              close(
                fault,
                readmission,
                "admission_unknown",
                () => readmission.writing
              ),
              close(
                fault,
                retry,
                "retry_unknown",
                () => progress.stage === "settling" && !readmission.writing
              )
            )
        );
        if (Attempt.isFailure(retried)) {
          // Either write's outcome is unknown and has stopped this owner.
          if (readmission.writing || progress.stage === "settling") {
            return routingFailure(
              retried.failure.inventory ? unavailable() : retried.failure
            );
          }
          // The first settlement committed and the new admission was refused
          // before it began: record the first refusal. A stopped owner writes
          // nothing more; its successor makes the delivery ready on startup.
          // It opens no transaction for it either.
          if (services.stopped()) {
            return yield* Effect.fail(unavailable());
          }
          if (!(yield* confirm(services))) {
            return yield* Effect.fail(unavailable());
          }
          yield* watched(fault, "retry_deadline", "retry_unknown", (time) =>
            outlast(
              time,
              Effect.gen(function* recordThrottle() {
                yield* check;
                // Checked after the lease check too, which can wait.
                if (services.stopped()) {
                  return yield* Effect.fail(unavailable());
                }
                yield* outbox.finish(previous.id, first.status, usage);
                // A fault while the throttle was written rolls it back.
                if (services.stopped()) {
                  return yield* Effect.fail(unavailable());
                }
              })
            )
          ).pipe(Effect.mapError(unavailable));
          const refused = routingFailure(retried.failure);
          return retried.failure.reason === "capacity" ||
            retried.failure.inventory ||
            outweighs(first, refused)
            ? sooner(result.failure, retried.failure.backInSeconds)
            : refused;
        }
        ticket = retried.success;
        // Keep the first refusal for the caller. Settle the new ticket
        // according to what actually happened on this attempt.
        throttle = result.failure;
        result = keepRefusal(first, yield* attempt(ticket));
      }
      const inventoryFailure = result.failure?.code === "inventory_unavailable";
      yield* settle(
        ticket,
        result.outcome,
        result.usage
          ? outbox.finish(
              ticket.id,
              result.status,
              result.usage,
              "terminal",
              owners.get(ticket.id)
            )
          : outbox.finish(ticket.id, result.status, unused(result))
      ).pipe(Effect.mapError(unavailable));
      if (inventoryFailure) {
        return services.stopped()
          ? routingFailure(unavailable())
          : (throttle ?? result.failure);
      }
      return sooner(result.failure, waitOf(throttle));
    })
  ).pipe(
    Effect.match({ onFailure: routingFailure, onSuccess: (value) => value })
  );
};

const checkFresh = (services: Services) => {
  if (!services.fresh()) {
    throw new StaleOwnerError();
  }
};

// The turn counts until the caller has its ending, or a drain could release
// the lease in between and cut a complete answer. Its result is known before.
const counted = async (
  services: Services,
  output: Output,
  turn: () => ReturnType<typeof dispatch>
) => {
  const result = Promise.withResolvers<Refusal | undefined>();
  let admitted = false;
  const track = async () => {
    try {
      const reply = await services.run(
        Effect.suspend(() => {
          admitted = true;
          return turn();
        }).pipe(
          Effect.tap((settled) =>
            Effect.promise(async () => {
              // A stopped owner may not say anything more. Its cut rejects.
              if (!services.stopped()) {
                result.resolve(settled);
                await output.delivered;
              }
            })
          )
        ),
        output.signal
      );
      result.resolve(reply);
    } catch (error) {
      // Past the gate the request may have left, whatever ended it.
      if (admitted) {
        result.reject(new UnconfirmedTurnError());
      } else if (services.draining?.() === true) {
        result.resolve(draining);
      } else {
        result.reject(error);
      }
    }
  };
  void track();
  return await result.promise;
};

export const authorization =
  (services: Services): DoorOptions["authorize"] =>
  async (key, signal) => {
    const inspect = async (abort: AbortSignal) => {
      checkFresh(services);
      // A stopped owner asks Access nothing more, on any path.
      if (services.stopped()) {
        throw new StaleOwnerError();
      }
      const { directoryHistory, directoryRevision, ...principal } =
        await services.access.verify(key, abort);
      return { principal, directoryHistory, directoryRevision };
    };
    const { principal } = await inspect(signal);
    const refresh = async (abort: AbortSignal) => {
      const {
        principal: current,
        directoryHistory,
        directoryRevision,
      } = await inspect(abort);
      if (!isDeepStrictEqual(principal, current)) {
        throw new AccessVerificationError("forbidden");
      }
      if (directoryHistory !== undefined && directoryRevision !== undefined) {
        evidence.set(current, { directoryHistory, directoryRevision });
      }
      return current;
    };
    const recheck = async (abort: AbortSignal) => {
      await refresh(abort);
      checkFresh(services);
    };
    return {
      holder: { caller: principal.caller, credential: principal.credential },
      fresh: services.fresh,
      waitForConfirmation: services.waitForConfirmation,
      waitForNextConfirmation: services.waitForNextConfirmation,
      recheck,
      // A stopped owner reads no catalog; the door answers unavailable.
      discover: async (abort) => {
        await confirmFresh(services, abort);
        if (services.stopped()) {
          throw new StaleOwnerError();
        }
        const models = await services.run(
          services.restored.pipe(
            Effect.flatMap((ready) =>
              ready && !services.stopped()
                ? services.router.discover(principal, "quota")
                : Effect.fail(unavailable())
            )
          ),
          abort
        );
        await confirmFresh(services, abort);
        return models;
      },
      dispatch: async (input, output) => {
        if (services.draining?.() === true) {
          return draining;
        }
        const verify = Effect.tryPromise({
          try: async (abort) =>
            await refresh(AbortSignal.any([abort, output.signal])),
          catch: (cause) =>
            verifierUnavailable(cause)
              ? unavailableVerifier
              : new RoutingError({
                  reason: verificationFailure(cause).reason,
                  retryAfterSeconds: 1,
                }),
        });
        const over = services.asked?.();
        const told = {
          ...output,
          decided: () => {
            over?.();
            output.decided?.();
          },
        };
        let vain = true;
        let reply: Refusal | undefined;
        try {
          reply = await counted(services, output, () =>
            dispatch(services, principal, verify, input, told)
          );
          vain = reply?.status === 503;
        } finally {
          // Whoever left early waited for nobody.
          over?.(vain && !output.signal.aborted);
        }
        // A definitive HTTP denial carries no model output. A pause after
        // Access answered must not turn it into a retryable refusal.
        if (reply?.status === 401 && output.write) {
          return reply;
        }
        // A stale stream closes without a terminal event.
        await confirmed(reply, async () => {
          await confirmFresh(services, output.signal);
        });
        return reply;
      },
    };
  };
