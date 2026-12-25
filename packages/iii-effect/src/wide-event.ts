// One wide event per unit of work, built by evlog: an invocation, or a session. The unit owns
// its outcome; event-record.ts makes it safe and sends it to the engine.
import { Cause, Effect, Exit, Option } from "effect";
import type { RequestLogger } from "evlog";
import { EvlogLogger, withLogger } from "evlog/effect";

import { expectedError, identitySource, messageOf } from "./errors.ts";
import { jsonSafe, prepareEvent } from "./event-safe.ts";
import { isRecord } from "./is-record.ts";
import { loggable, namingWithin } from "./logged-failures.ts";
import type { Invocation } from "./service.ts";
import { defectOf } from "./wire.ts";

export interface InvocationInfo {
  readonly functionId: string;
  readonly workerName: string;
  readonly invocation: Invocation | undefined;
}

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
    const error = expectedError(identitySource(failure.value));
    logger.set({ failure: error.name, outcome: "failure" });
    logger.error(error);
    return;
  }
  logger.set({ outcome: "failure" });
  // With payloads on, event preparation takes host paths out of the remaining diagnostics.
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

/** What evlog takes as an event's fields. */
type Fields = Parameters<RequestLogger["set"]>[0];

/** `fields` with each failure in them named, not quoted. */
const namedFields = (fields: Fields | undefined): Fields => {
  const named = namingWithin(fields);
  return isRecord(named) ? named : {};
};

const errorOf = (given: Error | string): Error | string => {
  const said = given instanceof Error ? loggable(given) : given;
  return said instanceof Error ? said : given;
};

/**
 * The logger handed to the code: a `set` that throws (a getter that throws in the fields, a
 * proxy) records why on the event instead of failing the unit of work.
 */
const guarded = (logger: RequestLogger): RequestLogger => {
  const set = (fields: Fields) => {
    try {
      logger.set(namedFields(fields));
    } catch (error) {
      const copy = jsonSafe(namedFields(fields));
      logger.set({
        ...(typeof copy === "object" && copy !== null ? copy : {}),
        evlog: { setFailed: messageOf(namingWithin(error)) },
      });
    }
  };
  const ours: Partial<RequestLogger> = {
    debug: (message, fields) => {
      logger.debug(message, namedFields(fields));
    },
    error: (given, fields) => {
      logger.error(errorOf(given), namedFields(fields));
    },
    fatal: (message, fields) => {
      logger.fatal(message, namedFields(fields));
    },
    info: (message, fields) => {
      logger.info(message, namedFields(fields));
    },
    set,
    trace: (message, fields) => {
      logger.trace(message, namedFields(fields));
    },
    warn: (message, fields) => {
      logger.warn(message, namedFields(fields));
    },
  };
  // Everything else is the logger's own; `this` stays the logger for its methods.
  const named = new Map<string | symbol, unknown>(Object.entries(ours));
  return new Proxy(logger, {
    get: (target, property, receiver): unknown =>
      named.get(property) ?? Reflect.get(target, property, receiver),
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
