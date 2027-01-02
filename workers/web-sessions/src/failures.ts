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
  "consent",
  "unexpected_redirect",
  "sign_in_failed",
  "account_not_found",
  "sign_in_incomplete",
  "sign_in_interrupted",
  "check_refused",
  "sign_in_unavailable",
  "not_confirmed",
  "payment_confirmation",
]);
export type Why = typeof Why.Type;

/** The steps of a run that had acted before it stopped, numbered from 1. */
const Acted = Schema.optionalKey(
  Schema.Array(Schema.Int).annotate({
    description:
      "The steps of the run that had acted (clicked, typed, sent) before it stopped: they may have changed something, so read back before trying again. The run is never repeated on its own",
  })
);

export const CheckStatus = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 400, maximum: 999 })).annotate({
    description: "HTTP status when the site refused the sign-in check",
  })
);

/** The account needs its person: nothing is retried until they act. */
export class NeedsPerson extends Schema.TaggedError<NeedsPerson>()(
  "NeedsPerson",
  {
    account: Schema.String,
    acted: Acted,
    check_status: CheckStatus,
    fix: Schema.String,
    site: Schema.String,
    why: Why,
  }
) {
  override get message() {
    const acted =
      this.acted === undefined || this.acted.length === 0
        ? ""
        : ` (steps ${this.acted.join(", ")} had acted: read back before trying again)`;
    return `${this.site} account ${this.account} needs its person (${this.why})${acted}: ${this.fix}`;
  }
}

/** The page no longer looks the way the service worker expects: its steps need updating. */
export class PageChanged extends Schema.TaggedError<PageChanged>()(
  "PageChanged",
  {
    acted: Acted,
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
    acted: Acted,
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

/** Refusals a service worker can tell apart and say to a person in its own words. */
export const NotAllowedCode = Schema.Literals(["hosts_move_while_signed_in"]);

/** The run asked for something the site's description does not allow. Nothing was sent. */
export class NotAllowed extends Schema.TaggedError<NotAllowed>()("NotAllowed", {
  code: Schema.optionalKey(
    NotAllowedCode.annotate({
      description:
        "hosts_move_while_signed_in: registering again would move the site to other hosts while accounts are signed in there; the description was not taken",
    })
  ),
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
  {
    /** A hand-over can tell a missing setting from a temporary outage. */
    kind: Schema.optionalKey(Schema.Literals(["setup", "temporary"])),
    reason: Schema.String,
    site: Schema.String,
  }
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

/**
 * Why a route is not available, as a code a page can say something true about without reading
 * `reason`. `down`: the route is not up and its cause is not stated (an exit node not joined, a
 * daemon not started); `exit_offline`: its exit node is offline; `starting`: up, but its gates,
 * proxy or exit proof are not there yet; `no_tailscale`: the tailscale worker does not answer;
 * `browser_takes_no_proxy`: iii's browser here takes no proxy per tab; `elsewhere`: the route
 * runs on another device, which iii cannot reach yet.
 */
export const RouteState = Schema.Literals([
  "down",
  "exit_offline",
  "starting",
  "no_tailscale",
  "browser_takes_no_proxy",
  "elsewhere",
]);
export type RouteState = typeof RouteState.Type;

/** The account's route (another machine, a hosted browser) is not available yet. */
export class RouteUnavailable extends Schema.TaggedError<RouteUnavailable>()(
  "RouteUnavailable",
  {
    reason: Schema.String,
    route: Schema.String,
    site: Schema.String,
    /** Why, as a code; older producers leave it out. */
    state: Schema.optionalKey(RouteState),
    /** The route's name as the person set it (`home`), when it is an egress route. */
    egress: Schema.optionalKey(Schema.String),
  }
) {
  override get message() {
    return `${this.site} is set to run on ${this.route}, which is not available: ${this.reason}`;
  }
}

/** Every value the MaybeDone producers use: a failure tag, or NeedsPerson and its finite why. */
export const MaybeDoneCause = Schema.Literals([
  "BrowserFailed",
  "NeedsPerson",
  "NeedsPerson never_signed_in",
  "NeedsPerson signed_out",
  "NeedsPerson second_factor",
  "NeedsPerson captcha",
  "NeedsPerson confirm_identity",
  "NeedsPerson consent",
  "NeedsPerson unexpected_redirect",
  "NeedsPerson sign_in_failed",
  "NeedsPerson account_not_found",
  "NeedsPerson sign_in_incomplete",
  "NeedsPerson sign_in_interrupted",
  "NeedsPerson check_refused",
  "NeedsPerson sign_in_unavailable",
  "NeedsPerson not_confirmed",
  "NotAllowed",
  "NotAsAgreed",
  "PageChanged",
  "RouteUnavailable",
  "SiteUnavailable",
  "StoreFailed",
  "TooFast",
]);
export type MaybeDoneCause = typeof MaybeDoneCause.Type;

/**
 * A run failed after its committing step had acted: the purchase, the message, the booking may
 * have happened. Read the site back before trying again; never run it again blind.
 */
export class MaybeDone extends Schema.TaggedError<MaybeDone>()("MaybeDone", {
  cause: MaybeDoneCause.annotate({
    description:
      "What stopped the run after the commit: a failure tag, or NeedsPerson followed by its reason.",
  }),
  committed: Schema.Int.annotate({
    description: "The step marked `commits`, numbered from 1",
  }),
  needs: Schema.optionalKey(
    Why.annotate({
      description:
        "When what stopped it needs the person (signed out, a captcha): the account is marked as for NeedsPerson",
    })
  ),
  site: Schema.String,
  step: Schema.Int.annotate({ description: "The step that failed" }),
}) {
  override get message() {
    return `${this.site}: step ${this.step} failed (${this.cause}) after step ${this.committed} committed; it may have happened, so read it back before trying again`;
  }
}

/** Every failure a call that commits no step can end in: json and download. */
export const CallFailure = Schema.Union([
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

/**
 * Every failure, a run's MaybeDone among them (only once its committing step acted): what a
 * service worker passing web-sessions' failures on declares.
 */
export const Failure = Schema.Union([CallFailure, MaybeDone]);

/** What a run can fail with. */
export const RunFailure = Failure;
