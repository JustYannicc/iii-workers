/* oxlint-disable max-classes-per-file -- the two failures Google Health has beyond connect's. */
// What Google Health can answer that connect's kit does not name: an account that never set up
// Google Health, and a request over Google's rate limit; and a route too large for iii's storage.
import { Schema } from "effect";
import { GOOGLE_HEALTH_SET_UP_URL } from "health/contracts";

import { service } from "./service.ts";

export const GOOGLE_HEALTH_NOT_SET_UP_REASON =
  "This Google account has not set up Google Health, so there is no health data to read. The person opens Google Health's setup page (set_up_url) in a browser signed in to the account, sets it up, and tries again.";

/**
 * The Google account has not set up Google Health (Google answers 400 FAILED_PRECONDITION with
 * reason ACCOUNT_NOT_LINKED). Only the person can fix it, at `set_up_url`.
 */
export class HealthNotSetUp extends Schema.TaggedError<HealthNotSetUp>()(
  "HealthNotSetUp",
  {
    reason: Schema.Literal(GOOGLE_HEALTH_NOT_SET_UP_REASON),
    set_up_url: Schema.Literal(GOOGLE_HEALTH_SET_UP_URL).annotate({
      description:
        "Where the person sets up Google Health for this Google account, in a browser signed in to it.",
    }),
  }
) {
  override get message() {
    return this.reason;
  }
}

/**
 * Google Health refused the request over its rate limit (429 RESOURCE_EXHAUSTED): by default 300 requests a
 * minute per person, 150 for an app Google has not verified
 * (https://developers.google.com/health/rate-limits).
 */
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

/**
 * A workout's route is over the 10 MiB iii's storage worker takes in one call, so nothing was
 * kept. `partial: false` leaves out the points without a position.
 */
export class RouteTooLarge extends Schema.TaggedError<RouteTooLarge>()(
  "RouteTooLarge",
  {
    bytes: Schema.Int.annotate({ description: "The route's size, bytes." }),
    limit_bytes: Schema.Int.annotate({
      description: "The most iii's storage worker takes in one call, bytes.",
    }),
    reason: Schema.String,
  }
) {
  override get message() {
    return this.reason;
  }
}

/** What any Google Health function can fail with. The first two, and HealthNotSetUp, need a person. */
export const Failure = Schema.Union([
  service.Failure,
  HealthNotSetUp,
  RateLimited,
]);
