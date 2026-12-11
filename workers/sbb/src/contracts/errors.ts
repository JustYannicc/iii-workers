/* oxlint-disable max-classes-per-file -- the worker's failures, one place. */
import { Schema } from "effect";

/**
 * Something a person does in their SBB account that SBB offers no API for: it needs the person's
 * signed-in SBB session or their phone, which the failure names.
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

/** What a buy was given is not the quote that was offered, or SBB now sells it differently. */
export class Changed extends Schema.TaggedError<Changed>()("Changed", {
  detail: Schema.String,
  what: Schema.Array(
    Schema.Literals([
      "journey",
      "product",
      "class",
      "travellers",
      "station",
      "dates",
      "plate",
      "ticket",
      "refund",
      "fee",
      "total",
    ])
  ),
}) {
  override get message() {
    return `Nothing bought: ${this.what.join(", ")} changed since the quote (${this.detail}). Ask for a new quote.`;
  }
}

/** A quote that does not exist, was used, or ran out. */
export class QuoteGone extends Schema.TaggedError<QuoteGone>()("QuoteGone", {
  quote: Schema.String,
  why: Schema.Literals(["unknown", "used", "expired"]),
}) {
  override get message() {
    return `Quote ${this.quote} is ${this.why}: ask for a new one.`;
  }
}

/** No person allowed this very purchase in iii's approval-gate. */
export class NotThroughApproval extends Schema.TaggedError<NotThroughApproval>()(
  "NotThroughApproval",
  { quote: Schema.String }
) {
  override get message() {
    return `No person approved this purchase of quote ${this.quote} in iii's approval-gate. A purchase runs only while the gate holds that very call for the person who allowed it; an allow rule, an "approve always" grant or a direct call does not count. Ask again.`;
  }
}
