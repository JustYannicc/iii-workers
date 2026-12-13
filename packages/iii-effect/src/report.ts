// What `serve` hands the `ErrorReporter`s in its context when an invocation fails, as Effect's
// `HttpEffect` does for a request: every reason of the cause but the caller's own (invalid input)
// and the rules' decisions (denied, held). Reporters skip interruptions themselves.
import { Cause, Effect, ErrorReporter, Schema } from "effect";

import { CallFailed } from "./failures.ts";
import { payloadsOffTraces } from "./payloads-off.ts";
import { Denied, Held, InvalidInput } from "./wire.ts";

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
  return error;
};

// A nested call's failure says what went wrong further down in its message: a callee's schema
// issue (`invalid_input`, `invalid_output`, `undecodable_failure`), a defect it passed on. With
// payloads off only its code and the function it names reach the reporter.
const withheldCallFailed = (failed: CallFailed): CallFailed =>
  new CallFailed({
    code: failed.code,
    functionId: failed.functionId,
    message: `${failed.functionId} failed with ${failed.code} (the message is withheld: payloads are off)`,
  });

/** With payloads off, what a reason becomes so that it holds no value of the person's. */
const privateReason = (
  functionId: string,
  reason: Cause.Reason<unknown>
): Cause.Reason<unknown> => {
  if (reason._tag === "Fail" && reason.error instanceof CallFailed) {
    return Cause.makeFailReason(withheldCallFailed(reason.error));
  }
  if (reason._tag !== "Die") {
    return reason;
  }
  const { defect } = reason;
  if (defect instanceof CallFailed) {
    return Cause.makeDieReason(withheldCallFailed(defect));
  }
  // Also one wrapped once, as a defect made from a schema error's `cause`.
  const schemaError =
    Schema.isSchemaError(defect) ||
    (defect instanceof Error && Schema.isSchemaError(defect.cause));
  return schemaError
    ? Cause.makeDieReason(withheldSchemaError(functionId))
    : reason;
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
    .map((reason) => (off ? privateReason(functionId, reason) : reason));
  const same =
    reasons.length === cause.reasons.length &&
    reasons.every((reason, index) => reason === cause.reasons[index]);
  return same ? cause : Cause.fromReasons(reasons);
};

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
