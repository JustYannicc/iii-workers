// What `serve` hands the `ErrorReporter`s in its context when an invocation fails, as Effect's
// `HttpEffect` does for a request: every reason of the cause but the caller's own (invalid input)
// and the rules' decisions (denied, held). Reporters skip interruptions themselves.
import { Cause, Effect, ErrorReporter, Predicate, Schema } from "effect";

import {
  isExpectedError,
  isReportedError,
  reportedError,
  reporterAnnotationsOf,
} from "./errors.ts";
import { CallFailed } from "./failures.ts";
import { payloadsOffTraces } from "./payloads-off.ts";
import { defectOf, Denied, Held, InvalidInput } from "./wire.ts";

// Answers to the caller, not failures of the worker: `HttpEffect` leaves out its 400s the same way.
// `InvalidInput`'s message is the input schema's issue, which a check may write with the input in it.
const notTheWorkers = [InvalidInput, Denied, Held];

// A schema error can carry the value that broke it: a check's message may quote it, and a parse
// with `reportInput` keeps it on the issue. The value is an output the handler built or a response
// it decoded; with payloads off it stays in the worker, and the reporter learns only which function.
const withheldSchemaError = (functionId: string): Error => {
  const error = new Error(
    `${functionId}: a value did not match its schema (the issue is withheld: payloads are off)`
  );
  error.name = "SchemaError";
  Reflect.deleteProperty(error, "stack");
  return error;
};

// A defect may imitate a tagged failure. Keep only codes the framework itself uses.
const knownCallCodes = new Set([
  "denied",
  "held",
  "interrupted",
  "invalid_input",
  "invalid_output",
  "invocation_failed",
  "redacted_failure",
  "rules_unavailable",
  "undecodable_failure",
  "FORBIDDEN",
  "TIMEOUT",
  "function_not_found",
]);

const privateDefects = new WeakMap<object, Error>();

const privateDefect = (
  functionId: string,
  reason: Cause.Die | Cause.Fail<unknown>
): Error => {
  const defect = reason._tag === "Die" ? reason.defect : reason.error;
  if (!Predicate.isObject(defect)) {
    return defectOf(defect);
  }
  const existing = privateDefects.get(defect);
  if (existing !== undefined) {
    return existing;
  }
  let error = defectOf(defect);
  try {
    if (defect instanceof CallFailed) {
      const { code } = defect;
      if (knownCallCodes.has(code)) {
        error = reportedError({ _tag: "CallFailed", code });
      }
    } else if (
      Schema.isSchemaError(defect) ||
      (defect instanceof Error && Schema.isSchemaError(defect.cause))
    ) {
      error = withheldSchemaError(functionId);
    }
  } catch {
    // Reading a thrown object's properties can itself throw. Keep the fixed description.
  }
  Object.assign(error, reporterAnnotationsOf(defect));
  // Explicit and automatic reports of the same error must still deduplicate.
  privateDefects.set(defect, error);
  privateDefects.set(error, error);
  return error;
};

const isTaggedError = Schema.is(Schema.Struct({ _tag: Schema.String }));

const taggedReason = (reason: Cause.Reason<unknown>): Cause.Reason<unknown> => {
  if (reason._tag === "Fail") {
    if (Schema.isSchemaError(reason.error)) {
      return reason;
    }
    if (reason.error instanceof Error && isExpectedError(reason.error)) {
      return isReportedError(reason.error)
        ? reason
        : Cause.makeFailReason(reportedError(reason.error));
    }
    if (isTaggedError(reason.error)) {
      return Cause.makeFailReason(reportedError(reason.error));
    }
  }
  if (reason._tag === "Die") {
    if (
      Schema.isSchemaError(reason.defect) ||
      (reason.defect instanceof Error &&
        Schema.isSchemaError(reason.defect.cause))
    ) {
      return reason;
    }
    if (reason.defect instanceof Error && isExpectedError(reason.defect)) {
      return isReportedError(reason.defect)
        ? reason
        : Cause.makeDieReason(reportedError(reason.defect));
    }
    if (isTaggedError(reason.defect)) {
      return Cause.makeDieReason(reportedError(reason.defect));
    }
  }
  return reason;
};

/** The cause a failed invocation of `functionId` reports. */
export const reportable = (
  functionId: string,
  cause: Cause.Cause<unknown>
): Cause.Cause<unknown> => {
  const off = payloadsOffTraces();
  const reasons = cause.reasons
    .filter(
      (reason) =>
        reason._tag !== "Fail" ||
        !notTheWorkers.some((kind) => reason.error instanceof kind)
    )
    .map((reason) => {
      if (off && reason._tag === "Die") {
        return Cause.makeDieReason(privateDefect(functionId, reason));
      }
      const tagged = taggedReason(reason);
      if (
        off &&
        tagged === reason &&
        reason._tag === "Fail" &&
        !(reason.error instanceof Error && isReportedError(reason.error))
      ) {
        return Cause.makeFailReason(privateDefect(functionId, reason));
      }
      return tagged;
    });
  const same =
    reasons.length === cause.reasons.length &&
    reasons.every((reason, index) => reason === cause.reasons[index]);
  return same ? cause : Cause.fromReasons(reasons);
};

/** Wrap each active reporter so explicit reports inside a handler get the same redaction. */
export const safeErrorReporters = (
  functionId: string,
  reporters: ReadonlySet<ErrorReporter.ErrorReporter>
): ReadonlySet<ErrorReporter.ErrorReporter> =>
  new Set(
    [...reporters].map((reporter) => ({
      [ErrorReporter.TypeId]: ErrorReporter.TypeId,
      report: (
        options: Parameters<ErrorReporter.ErrorReporter["report"]>[0]
      ) => {
        reporter.report({
          ...options,
          cause: reportable(functionId, options.cause),
        });
      },
    }))
  );

/** Report `self`'s failure to the reporters in its context, then fail with it unchanged. */
export const reportFailure =
  (functionId: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.tapCause(self, (cause) =>
      Effect.gen(function* reportCause() {
        const reporters = yield* ErrorReporter.CurrentErrorReporters;
        if (reporters.size > 0) {
          // A reporter that throws must not change what the caller and the wide event get.
          yield* Effect.exit(
            ErrorReporter.report(reportable(functionId, cause))
          );
        }
      })
    );
