/* oxlint-disable max-classes-per-file -- the worker's failures, one place. */
import { Schema } from "effect";
import { CallFailure } from "web-sessions/contracts";

/**
 * Something a person does in their SBB account that SBB offers no API for: it needs an unavailable
 * web or phone operation, which the failure names.
 */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, route: Schema.String }
) {
  override get message() {
    return `SBB offers no API for ${this.capability}; it needs ${this.route}.`;
  }
}

/** Something no route can do for an agent. The failure says why and what to do instead. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  {
    capability: Schema.String,
    reason: Schema.String,
  }
) {
  override get message() {
    return `${this.capability} cannot be done from here: ${this.reason}`;
  }
}

/** SBB did not answer a question about the account. Its own words are not passed on. */
export class SbbRefused extends Schema.TaggedError<SbbRefused>()("SbbRefused", {
  asked: Schema.String.annotate({
    description: "Which of this worker's questions it was, such as Orders.",
  }),
  status: Schema.Int.annotate({
    description:
      "SBB's HTTP status. 200 when it answered with a failure instead of the data, as its API does.",
  }),
}) {
  override get message() {
    return `SBB did not answer ${this.asked} (HTTP ${this.status}). Try again later; signing in again does not help unless the account asks for it.`;
  }
}

/** SBB's answer is not in the shape this worker reads: the worker needs a change, not the person. */
export class UnexpectedAnswer extends Schema.TaggedError<UnexpectedAnswer>()(
  "UnexpectedAnswer",
  {
    asked: Schema.String.annotate({
      description: "Which of this worker's questions it was, such as Orders.",
    }),
    at: Schema.Array(Schema.String).annotate({
      description:
        "The fields that did not fit, by name, never what they held. An asterisk stands for an entry of a list.",
    }),
  }
) {
  override get message() {
    const at = this.at.filter((place) => place !== "");
    return `SBB's answer to ${this.asked} is not in the shape this worker reads${at.length === 0 ? "" : ` (at ${at.join(", ")})`}; the worker needs a change.`;
  }
}

/** The order has no such document on SBB's site. */
export class NoDocument extends Schema.TaggedError<NoDocument>()("NoDocument", {
  id: Schema.String,
  kind: Schema.Literals(["ticket", "receipt"]),
  why: Schema.Literals([
    "unknown_order",
    "none_offered",
    "activate_first",
    "refunded",
  ]).annotate({
    description:
      "unknown_order: SBB knows no order with this id. none_offered: it has the order, and no such document to download for it. activate_first: the ticket's travel days have to be activated at SBB before use, and its PDF is a sales receipt (kind receipt). refunded: SBB marks its tickets as refunded, exchanged or the like, whole or in part, and this worker then gives no PDF of them.",
  }),
}) {
  override get message() {
    return {
      activate_first: `The travel days of order ${this.id} have to be activated at SBB before use. Its PDF is a sales receipt, not a ticket: ask for kind receipt.`,
      none_offered: `SBB offers no ${this.kind} to download for order ${this.id}.`,
      refunded: `SBB marks the tickets of order ${this.id} as refunded, exchanged or the like, whole or in part, so this worker gives no PDF of them. Look at the order on sbb.ch; sbb::tickets::list says how much was refunded.`,
      unknown_order: `SBB knows no order ${this.id} on this account.`,
    }[this.why];
  }
}

/** What reading the account can fail with: web-sessions' own failures, passed on, and SBB's. */
export const ReadFailure = Schema.Union([
  CallFailure,
  SbbRefused,
  UnexpectedAnswer,
]);
