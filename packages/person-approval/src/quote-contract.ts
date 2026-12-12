/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The quote half's failure, for a worker's contracts; needs no Node.
import * as Schema from "effect/Schema";

/**
 * Why a quote cannot be spent: `unknown` (never offered to this function and account, or not
 * readable since the worker restarted), `used`, `expired`, or `changed` (what the call gives
 * differs from what was offered; `changed` names the fields).
 */
export const QuoteReason = Schema.Literals([
  "unknown",
  "used",
  "expired",
  "changed",
]);
export type QuoteReason = typeof QuoteReason.Type;

/** A quote that cannot be spent. Nothing was done; quote again. */
export class QuoteRefused extends Schema.TaggedError<QuoteRefused>()(
  "QuoteRefused",
  {
    changed: Schema.Array(Schema.String),
    message: Schema.String,
    quote: Schema.String,
    reason: QuoteReason,
  }
) {}
