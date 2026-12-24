// Whether the site no longer takes the account for signed in. What such an answer or page leaves in
// the browser (a visitor's cookies, a session cookie taken back) is never saved over the account's
// session, which may still work: the next renewal, or the person, starts from that one.
import { Effect, Option, Schedule } from "effect";
import { EvlogLogger } from "iii-effect";

import type { Answer, Probe, Tab } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { homesOf, speaksFor } from "./origin.ts";
import { hostsOf, signedOut } from "./rules.ts";

/** An answer to a call: signed out, or a bot wall in its place. */
export const turnsAway = (site: Site, answer: Answer): boolean =>
  answer.challenged === true || signedOut(site, answer);

/** What any site's sign-in form has: a password field, or the name asked for first. */
const FORM = ["input[type=password]", 'input[autocomplete~="username"]'];

const CODE = 'input[autocomplete="one-time-code"]';

/** What the site asks a person for while they sign in, a code included. */
export const asksOf = (site: Site) => [
  ...FORM,
  CODE,
  ...[site.sign_in?.password, site.sign_in?.username].filter(
    (css) => css !== undefined
  ),
];

export const checksOf = (site: Site) => {
  const { password, username } = site.sign_in ?? {};
  const { signed_out: marker } = site.signed_in;
  return {
    asks: [...FORM, password, username].filter((css) => css !== undefined),
    signed_in: "css" in site.signed_in ? [site.signed_in.css] : [],
    signed_out: marker === undefined ? [] : [marker],
  };
};

const forVisitor = ({ matched }: Probe) =>
  matched.includes("signed_out") ||
  (matched.includes("asks") && !matched.includes("signed_in"));

/** A look that a moving page cut off is made again: once says nothing of the account. */
export const lookedAgain = <A, E, R>(look: Effect.Effect<A, E, R>) =>
  look.pipe(Effect.retry({ schedule: Schedule.spaced(250), times: 2 }));

/** The open page is one for a visitor: the site's signed-out element, or a form to sign in. */
export const showsSignIn = (tab: Tab, site: Site) =>
  tab.probe(checksOf(site)).pipe(Effect.map(forVisitor), lookedAgain);

/**
 * Where the page the work left the tab on turned the account away; nothing when it did not. That
 * is so when the page is a visitor's, is somewhere that cannot speak for the account
 * (its sign-in provider, another site), or is the page that shows whether it is signed in and does
 * not show it. Any other page is not known to be signed out.
 */
const turnedAwayAt = (tab: Tab, site: Site) =>
  Effect.gen(function* look() {
    const seen = yield* tab.probe(checksOf(site));
    if (!speaksFor(site, seen.origin) || forVisitor(seen)) {
      return Option.some(seen.origin);
    }
    if (
      !("css" in site.signed_in) ||
      // Another host of the site may say nothing of who is signed in, on the same path too.
      !homesOf(site).includes(seen.origin) ||
      seen.path !== site.signed_in.path ||
      seen.matched.includes("signed_in")
    ) {
      return Option.none<string>();
    }
    // A header can come after the page: only this page is waited for.
    const later = yield* tab.probe(checksOf(site), "indicator");
    return later.matched.includes("signed_in")
      ? Option.none<string>()
      : Option.some(later.origin);
  }).pipe(lookedAgain);

/** Whether the page the work left the tab on turned the account away. */
export const asksToSignIn = (tab: Tab, site: Site) =>
  turnedAwayAt(tab, site).pipe(Effect.map(Option.isSome));

/** Why a session was not saved, and on which of the site's origins, on the current event. */
export const noteNotSaved = (said: {
  readonly origin?: string;
  readonly why: "not_looked_at" | "turned_away";
}) =>
  Effect.gen(function* note() {
    const log = yield* Effect.serviceOption(EvlogLogger);
    if (Option.isSome(log)) {
      log.value.set({ web: { not_saved: said } });
    }
  });

/**
 * Whether what the work left in the tab may be saved over the account's session: not when its page
 * turned the account away, nor when it cannot be looked at, since it may have. The event says why
 * not, and the page's origin where the site's description names it. Any other is the site's choice, and
 * stays out.
 */
export const maySave = (tab: Tab, site: Site) =>
  Effect.gen(function* last() {
    const at = yield* Effect.option(turnedAwayAt(tab, site));
    if (Option.isNone(at)) {
      yield* noteNotSaved({ why: "not_looked_at" });
      return false;
    }
    if (Option.isNone(at.value)) {
      return true;
    }
    const origin = at.value.value;
    yield* noteNotSaved(
      hostsOf(site).includes(origin)
        ? { origin, why: "turned_away" }
        : { why: "turned_away" }
    );
    return false;
  });
