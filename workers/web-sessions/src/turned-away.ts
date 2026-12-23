// Whether the site no longer takes the account for signed in. What such an answer or page leaves in
// the browser (a visitor's cookies, a session cookie taken back) is never saved over the account's
// session, which may still work: the next renewal, or the person, starts from that one.
import { Effect, Schedule } from "effect";

import type { Answer, Probe, Tab } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { homesOf, speaksFor } from "./origin.ts";
import { signedOut } from "./rules.ts";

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

const checksOf = (site: Site) => {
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

/**
 * Whether the person is still signing in on the open page: it asks for a name, a password or a
 * code, or for anything typed when it is not one of the site's. Not when the site shows them signed
 * in there (an account's own page can ask for a new password), nor when it cannot be seen.
 */
export const stillSigningIn = (tab: Tab, site: Site) =>
  tab
    .probe({
      form: asksOf(site),
      signed_in: checksOf(site).signed_in,
      typed: ["email", "tel", "text"].map((type) => `input[type=${type}]`),
    })
    .pipe(
      Effect.map(({ matched, origin }) =>
        site.origins.includes(origin)
          ? matched.includes("form") && !matched.includes("signed_in")
          : matched.includes("form") || matched.includes("typed")
      ),
      lookedAgain,
      Effect.orElseSucceed(() => false)
    );

/** The open page is one for a visitor: the site's signed-out element, or a form to sign in. */
export const showsSignIn = (tab: Tab, site: Site) =>
  tab.probe(checksOf(site)).pipe(Effect.map(forVisitor), lookedAgain);

/**
 * The page the work left the tab on is a visitor's, is somewhere that cannot speak for the account
 * (its sign-in provider, another site), or is the page that shows whether it is signed in and does
 * not show it. Any other page is not known to be signed out.
 */
export const asksToSignIn = (tab: Tab, site: Site) =>
  Effect.gen(function* look() {
    const seen = yield* tab.probe(checksOf(site));
    if (!speaksFor(site, seen.origin) || forVisitor(seen)) {
      return true;
    }
    if (
      !("css" in site.signed_in) ||
      // Another host of the site may say nothing of who is signed in, on the same path too.
      !homesOf(site).includes(seen.origin) ||
      seen.path !== site.signed_in.path ||
      seen.matched.includes("signed_in")
    ) {
      return false;
    }
    // A header can come after the page: only this page is waited for.
    const later = yield* tab.probe(checksOf(site), "indicator");
    return !later.matched.includes("signed_in");
  }).pipe(lookedAgain);
