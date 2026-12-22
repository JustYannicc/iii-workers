import { Data, Effect } from "effect";
import { SqlError } from "effect/sql";

import { PostgresSilenceError } from "./postgres-transport.ts";

type Step = "create_lease_table" | "acquire";
type Kind = "timeout" | "connection" | "denied" | "other";

export class WriterLeaseUnavailable extends Data.TaggedError(
  "WriterLeaseUnavailable"
)<{
  readonly step: Step;
  readonly kind: Kind;
}> {
  override get message() {
    return `${this.step} ${this.kind}`;
  }
}

const kindOf = (reason: SqlError.SqlError["reason"]): Kind => {
  if (reason._tag === "ConnectionError") {
    // Only the pinned driver's fixed local diagnostics distinguish checkout
    // and connect timeouts from other connection failures.
    return reason.cause instanceof PostgresSilenceError ||
      reason.operation === "acquireConnection" ||
      reason.message === "PgConnection: Connection timed out"
      ? "timeout"
      : "connection";
  }
  if (
    reason._tag === "AuthenticationError" ||
    reason._tag === "AuthorizationError"
  ) {
    return "denied";
  }
  return reason._tag === "StatementTimeoutError" ||
    reason._tag === "LockTimeoutError"
    ? "timeout"
    : "other";
};

export const leaseStartup =
  (step: Step) =>
  <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.mapError(work, (failure) =>
      SqlError.isSqlError(failure)
        ? new WriterLeaseUnavailable({ step, kind: kindOf(failure.reason) })
        : failure
    );
