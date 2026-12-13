// What `serve` hands the `ErrorReporter`s in its context when an invocation fails, as Effect's
// `HttpEffect` does for a request: every reason of the cause but the caller's own (invalid input)
// and the rules' decisions (denied, held). Reporters skip interruptions themselves.
import { Cause, Effect, ErrorReporter, Schema } from "effect";

import { payloadsOffTraces } from "./payloads-off.ts";
import { Denied, Held, InvalidInput } from "./wire.ts";

// Answers to the caller, not failures of the worker: `HttpEffect` leaves out its 400s the same way.
// `InvalidInput`'s message is the input schema's issue, which a check may write with the input in it.
const notTheWorkers = [InvalidInput, Denied, Held];

// A schema error can carry the value that broke it: a check's message may quote it, and a parse
// with `reportInput` keeps it on the issue. The value is an output the handler built or a response
// it decoded; with payloads off it stays in the worker, and the reporter learns only which function.
const withheld = (functionId: string): Error => {
  const error = new Error(
    `${functionId}: a value did not match its schema (the issue is withheld: payloads are off)`
  );
  error.name = "SchemaError";
  return error;
};

/** The cause a failed invocation of `functionId` reports. */
export const reportable = (
  functionId: string,
  cause: Cause.Cause<unknown>
): Cause.Cause<unknown> => {
  const off = payloadsOffTraces();
  let changed = false;
  const reasons = cause.reasons.flatMap((reason) => {
    if (
      reason._tag === "Fail" &&
      notTheWorkers.some((kind) => reason.error instanceof kind)
    ) {
      changed = true;
      return [];
    }
    if (off && reason._tag === "Die" && Schema.isSchemaError(reason.defect)) {
      changed = true;
      return [Cause.makeDieReason(withheld(functionId))];
    }
    return [reason];
  });
  return changed ? Cause.fromReasons(reasons) : cause;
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
