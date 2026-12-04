// One wide event per unit of work, built by evlog: an invocation, or a session. The unit owns
// its outcome; event-record.ts makes it safe and sends it to the engine.
import { Cause, Effect, Exit, Option, Predicate } from "effect";
import type { RequestLogger } from "evlog";
import { EvlogLogger, withLogger } from "evlog/effect";

import { messageOf } from "./errors.ts";
import { jsonSafe, prepareEvent } from "./event-safe.ts";
import type { Invocation } from "./service.ts";
import { defectOf } from "./wire.ts";

export interface InvocationInfo {
  readonly functionId: string;
  readonly workerName: string;
  readonly invocation: Invocation | undefined;
}

/** An expected failure as the event records it: its tag and message, no stack. */
const expectedError = (failure: unknown): Error => {
  const tag =
    Predicate.hasProperty(failure, "_tag") && typeof failure._tag === "string"
      ? failure._tag
      : "Failure";
  const own = failure instanceof Error ? messageOf(failure) : "";
  const message = own === "" ? tag : own;
  const error = new Error(message);
  error.name = tag;
  Reflect.deleteProperty(error, "stack");
  return error;
};

/** Put the outcome on the event: `outcome`, the typed failure's tag, and the error. */
const recordExit = (
  logger: RequestLogger,
  exit: Exit.Exit<unknown, unknown>
): void => {
  if (Exit.isSuccess(exit)) {
    logger.set({ outcome: "success" });
    return;
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    markInterrupted(logger);
    return;
  }
  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isSome(failure)) {
    const error = expectedError(failure.value);
    logger.set({ failure: error.name, outcome: "failure" });
    logger.error(error);
    return;
  }
  logger.set({ outcome: "failure" });
  // Raw here: the event's error loses this host's paths once, when the event is prepared.
  logger.error(defectOf(Cause.squash(exit.cause)));
};

const outcomeOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failure";
};

const markInterrupted = (logger: RequestLogger) => {
  logger.set({ outcome: "interrupted" });
  logger.setLevel("warn");
};

/**
 * The logger handed to the code: a `set` that throws (a getter that throws in the fields, a
 * proxy) records why on the event instead of failing the unit of work.
 */
const guarded = (logger: RequestLogger): RequestLogger => {
  const set = (fields: Record<string, unknown>) => {
    try {
      logger.set(fields);
    } catch (error) {
      const copy = jsonSafe(fields);
      logger.set({
        ...(typeof copy === "object" && copy !== null ? copy : {}),
        evlog: { setFailed: messageOf(error) },
      });
    }
  };
  // Everything else is the logger's own; `this` stays the logger for its methods.
  return new Proxy(logger, {
    get: (target, property, receiver): unknown =>
      property === "set" ? set : Reflect.get(target, property, receiver),
  });
};

/**
 * Run `self` as one wide event: evlog's `withLogger` opens it in a span named `action`, the
 * code adds fields through `EvlogLogger`, and the outcome closes it, on the event and as the
 * span's `iii.outcome` attribute. A typed failure, a defect or an interruption is one event; the
 * unit's span ends without the failure, so evlog does not record it a second time.
 */
export const asUnit =
  (action: string, fields: Record<string, unknown>) =>
  <A, E, R>(
    self: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, Exclude<R, EvlogLogger>> =>
    Effect.gen(function* unit() {
      const logger = yield* EvlogLogger;
      const exit = yield* Effect.exit(
        Effect.provideService(self, EvlogLogger, guarded(logger))
      );
      recordExit(logger, exit);
      yield* Effect.annotateCurrentSpan({ "iii.outcome": outcomeOf(exit) });
      return exit;
    }).pipe(
      // Interrupted from outside (shutdown): `Effect.exit` above never returns.
      Effect.onInterrupt(() =>
        Effect.map(Effect.service(EvlogLogger), markInterrupted)
      ),
      withLogger(action, { enrich: prepareEvent, fields }),
      Effect.flatten
    );

/** Run `self` as the wide event of one invocation. */
export const asWideEvent = (info: InvocationInfo) =>
  asUnit(info.functionId, {
    iii: {
      caller: info.invocation?.caller,
      function: info.functionId,
      invocation: info.invocation?.invocationId,
      worker: info.workerName,
    },
  });
