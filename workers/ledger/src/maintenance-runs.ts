import { Cause, Effect, FiberHandle, Option } from "effect";
import { SqlError } from "effect/sql";
import { sayOnChange } from "iii-effect";
import { privateSql } from "iii-effect-adapters/private-sql";

import { leftAtStop } from "./database.ts";

// The wait before each new try after a failed run. A pool stops once Ledger
// has been unavailable for 20 seconds, so the first tries come close together.
// Later ones leave a struggling database alone. The last wait repeats.
const waits = [1, 2, 2, 3, 3, 3, 10, 20, 40, 80, 160];
const longestWait = 300;

// Another try cannot repair a login, a grant, the schema or the data.
const lasting = new Set<SqlError.SqlErrorReason["_tag"]>([
  "AuthenticationError",
  "AuthorizationError",
  "ConstraintError",
  "SqlSyntaxError",
  "UniqueViolation",
]);

// A lost connection can fail the statement and then its rollback, which
// arrives as a defect. A lost lease, a refused setting and any other defect
// wait for the next scheduled run.
const canPass = (reason: Cause.Reason<unknown>) => {
  if (Cause.isInterruptReason(reason)) {
    return true;
  }
  const failure = Cause.isFailReason(reason) ? reason.error : reason.defect;
  return SqlError.isSqlError(failure)
    ? !lasting.has(failure.reason._tag)
    : Cause.isTimeoutError(failure);
};

type Outcome = "ready" | "retry" | "failed";

const said = {
  ready: undefined,
  retry: "it tries again within minutes",
  failed: "it waits for the next scheduled run",
} as const;

type Settle = (outcome: Outcome) => void;

// Nothing the driver said about a failure passes this point.
const attempt = <A, E>(run: Effect.Effect<A, E>, settle: Settle) =>
  Effect.matchCause(leftAtStop(run), {
    onFailure: (cause): Outcome =>
      cause.reasons.every(canPass) ? "retry" : "failed",
    onSuccess: (): Outcome => "ready",
  }).pipe(
    privateSql,
    Effect.tap((outcome) => {
      settle(outcome);
      return sayOnChange("Ledger maintenance", said[outcome]);
    })
  );

const retry = <A, E>(run: Effect.Effect<A, E>, settle: Settle) =>
  Effect.gen(function* retryRuns() {
    for (let tries = 0; ; tries += 1) {
      yield* Effect.sleep(`${waits[tries] ?? longestWait} seconds`);
      if ((yield* attempt(run, settle)) !== "retry") {
        return;
      }
    }
  });

/**
 * Runs maintenance one at a time and hands every outcome to `settle`. After a
 * failure that can pass, new tries follow in the background until one works
 * or fails for a lasting reason. A run asked for meanwhile is left to them.
 */
export const maintenanceRuns = (settle: Settle) =>
  Effect.gen(function* prepareRuns() {
    const retries = yield* FiberHandle.make();
    // Forked with this layer's services: a retry outlives the tick it follows.
    const fork = yield* FiberHandle.runtime(retries)();
    return <A, E>(run: Effect.Effect<A, E>, again = run) =>
      Effect.gen(function* runOnce() {
        if (Option.isSome(FiberHandle.getUnsafe(retries))) {
          return "retrying" as const;
        }
        const outcome = yield* attempt(run, settle);
        if (outcome === "retry") {
          fork(retry(again, settle));
        }
        return outcome;
      });
  });
