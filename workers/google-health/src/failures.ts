/* oxlint-disable max-classes-per-file -- the two failures Google Health has beyond connect's. */
// What Google Health can answer that connect's kit does not name: an account that never set up
// Google Health, and a request over Google's rate limit.
import { Schema } from "effect";

/**
 * The Google account has not set up Google Health (Google answers 400 FAILED_PRECONDITION with
 * reason ACCOUNT_NOT_LINKED). Only the person can fix it, at `set_up_url`.
 */
export class HealthNotSetUp extends Schema.TaggedError<HealthNotSetUp>()(
  "HealthNotSetUp",
  {
    reason: Schema.String,
    set_up_url: Schema.String.annotate({
      description:
        "Where the person sets up Google Health for this Google account, in a browser signed in to it.",
    }),
  }
) {
  override get message() {
    return this.reason;
  }
}

/** Google Health refused the request for now (429 RESOURCE_EXHAUSTED): 300 requests a minute per person. */
export class RateLimited extends Schema.TaggedError<RateLimited>()(
  "RateLimited",
  {
    reason: Schema.String,
    retry_after_seconds: Schema.optionalKey(
      Schema.Int.annotate({
        description: "How long Google asked to wait, when it said.",
      })
    ),
  }
) {
  override get message() {
    return this.reason;
  }
}
