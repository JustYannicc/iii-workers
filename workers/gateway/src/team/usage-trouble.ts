// What a person has to repair before the pool can keep usage records again.
// The step that failed says more than the error: the storage boundaries hide
// which row or right it was, on purpose.
import { Cause } from "effect";
import { PrivateSqlError } from "iii-effect-adapters/private-sql";
import { LedgerError } from "ledger/ingest";

import { InvalidAttempt } from "./usage-turn.ts";

/** `usage_record`: one that can't be delivered. `usage_quarter`: the database and
 * this writer disagree about a quarter, so a new writer may refuse to start.
 * `usage_database`: PostgreSQL refuses. */
export type UsageTrouble = "usage_record" | "usage_quarter" | "usage_database";

/** Only for a failure while the database answers. A lost lease is nobody's repair. */
export const usageTrouble = (
  cause: Cause.Cause<unknown>,
  closing: boolean
): UsageTrouble | undefined => {
  const [only] = cause.reasons;
  if (
    cause.reasons.length !== 1 ||
    only === undefined ||
    !Cause.isFailReason(only)
  ) {
    return;
  }
  const { error } = only;
  if (error instanceof PrivateSqlError) {
    return "usage_database";
  }
  if (error instanceof LedgerError) {
    if (error.reason === "incomplete") {
      return "usage_database";
    }
    return closing || error.reason === "sealed"
      ? "usage_quarter"
      : "usage_record";
  }
  if (error instanceof InvalidAttempt) {
    return closing ? "usage_quarter" : "usage_record";
  }
  return undefined;
};
