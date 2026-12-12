/* oxlint-disable max-classes-per-file, no-redeclare -- the contracts' failures live together; a schema and its type share a name. */
// Failures: each one says what happens next.
import { Schema } from "effect";
import { CallFailed } from "iii-effect/contract";

export const Why = Schema.Literals([
  "never_signed_in",
  "signed_out",
  "second_factor",
  "captcha",
  "confirm_identity",
  "sign_in_failed",
  "payment_confirmation",
]);
export type Why = typeof Why.Type;

/** The account needs its person: nothing is retried until they act. */
export class NeedsPerson extends Schema.TaggedError<NeedsPerson>()(
  "NeedsPerson",
  {
    account: Schema.String,
    fix: Schema.String,
    site: Schema.String,
    why: Why,
  }
) {
  override get message() {
    return `${this.site} account ${this.account} needs its person (${this.why}): ${this.fix}`;
  }
}

/** The page no longer looks the way the service worker expects: its steps need updating. */
export class PageChanged extends Schema.TaggedError<PageChanged>()(
  "PageChanged",
  {
    expected: Schema.String,
    site: Schema.String,
    step: Schema.Int,
  }
) {
  override get message() {
    return `${this.site} changed: step ${this.step} expected ${this.expected}`;
  }
}

/** The page says something else than the run was told to expect; the run stopped before going on. */
export class NotAsAgreed extends Schema.TaggedError<NotAsAgreed>()(
  "NotAsAgreed",
  {
    expected: Schema.String,
    found: Schema.String,
    site: Schema.String,
    step: Schema.Int,
  }
) {
  // The page's text stays in `found` for the caller and out of the message, which is logged.
  override get message() {
    return `${this.site}: step ${this.step} found something other than what was agreed`;
  }
}

/** The run asked for something the site's description does not allow. Nothing was sent. */
export class NotAllowed extends Schema.TaggedError<NotAllowed>()("NotAllowed", {
  reason: Schema.String,
  site: Schema.String,
}) {
  override get message() {
    return `not allowed on ${this.site}: ${this.reason}`;
  }
}

/** Going on now would be faster than a person; try again after `retry_after_ms`. */
export class TooFast extends Schema.TaggedError<TooFast>()("TooFast", {
  retry_after_ms: Schema.Int,
  site: Schema.String,
}) {
  override get message() {
    return `${this.site} is being used faster than a person would: try again in ${this.retry_after_ms} ms`;
  }
}

/** The site, the browser or the session store could not be reached; the account is untouched. */
export class SiteUnavailable extends Schema.TaggedError<SiteUnavailable>()(
  "SiteUnavailable",
  { reason: Schema.String, site: Schema.String }
) {
  override get message() {
    return `${this.site} could not be reached: ${this.reason}`;
  }
}

/** No service worker registered this site. */
export class UnknownSite extends Schema.TaggedError<UnknownSite>()(
  "UnknownSite",
  {
    site: Schema.String,
  }
) {
  override get message() {
    return `no site ${this.site} is registered with web-sessions`;
  }
}

/** The account's route (another machine, a hosted browser) is not available yet. */
export class RouteUnavailable extends Schema.TaggedError<RouteUnavailable>()(
  "RouteUnavailable",
  { reason: Schema.String, route: Schema.String, site: Schema.String }
) {
  override get message() {
    return `${this.site} is set to run on ${this.route}, which is not available: ${this.reason}`;
  }
}

export const Failure = Schema.Union([
  NeedsPerson,
  PageChanged,
  NotAsAgreed,
  NotAllowed,
  TooFast,
  SiteUnavailable,
  UnknownSite,
  RouteUnavailable,
  CallFailed,
]);
