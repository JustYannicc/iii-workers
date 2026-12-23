/* oxlint-disable max-classes-per-file -- the ways T3 can fail to answer read best side by side. */
// How a call to T3 fails. T3's own words may name a folder or a branch, so callers get the kind
// of refusal and never its message.
import { Schema } from "effect";

/** T3 is not connected: no address or token is set, it is away, or it refused the token. */
export class T3Away extends Schema.TaggedError<T3Away>()("T3Away", {
  reason: Schema.Literals(["off", "no_token", "refused", "unreachable"]),
}) {
  override get message() {
    return `T3 Code is not connected: ${this.reason}`;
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
