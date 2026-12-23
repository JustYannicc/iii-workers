/* oxlint-disable max-classes-per-file -- the ways T3 can fail to answer read best side by side. */
// How a call to T3 fails. T3's own words may name a folder or a branch, so callers get the kind
// of refusal and never its message.
import { Schema } from "effect";

/** Why there is no connection; `t3-code::status` says what each means. */
export const awayReason = Schema.Literals([
  "bad_token",
  "failing",
  "no_token",
  "off",
  "refused",
  "unreachable",
]);

/** T3 is not connected: no address or token is set, it is away, or it refused the token. */
export class T3Away extends Schema.TaggedError<T3Away>()("T3Away", {
  reason: awayReason,
}) {
  override get message() {
    return `T3 Code is not connected: ${this.reason}`;
  }
}

/**
 * The connection broke after the call was sent, so T3 may have done it. `request_id` is the one to
 * ask with again: the same one starts nothing twice.
 */
export class T3Unanswered extends Schema.TaggedError<T3Unanswered>()(
  "T3Unanswered",
  { request_id: Schema.String }
) {
  override get message() {
    return `T3 Code may have taken this. Ask again with request_id ${JSON.stringify(this.request_id)}`;
  }
}

/** T3 answered, and refused. */
export class T3Refused extends Schema.TaggedError<T3Refused>()("T3Refused", {
  call: Schema.String,
  refusal: Schema.String,
}) {
  override get message() {
    return `T3 Code refused ${this.call}: ${this.refusal}`;
  }
}
