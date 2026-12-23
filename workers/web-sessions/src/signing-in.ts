// Whether the page a person is on is still part of signing in. iii never moves such a page.
import { Effect } from "effect";
import { constUndefined } from "effect/Function";

import type { Probe, Tab } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { checksFor, classify } from "./session.ts";
import { asksOf, checksOf, lookedAgain } from "./turned-away.ts";

const redirectsOf = (site: Site) =>
  "endpoint" in site.signed_in ? site.signed_in.redirects : undefined;

/** The pages the site stops a person at while they sign in, whatever those show. */
const stopsAt = (site: Site, path: string) => {
  const redirects = redirectsOf(site);
  return [...(redirects?.challenge ?? []), ...(redirects?.consent ?? [])].some(
    (place) => path === place || path.startsWith(`${place}/`)
  );
};

/** The pages the site signs a person in on, or stops them at on the way. */
export const onTheWay = (site: Site, path: string) => {
  const redirects = redirectsOf(site);
  const places = [
    ...(redirects === undefined
      ? []
      : [...redirects.challenge, ...redirects.consent, ...redirects.login]),
    ...[site.sign_in?.path, site.sign_in_start?.path].filter(
      (place) => place !== undefined
    ),
  ].map((place) => place.replace(/\/(?:\*\*)?$/u, ""));
  // A sign-in can start on the page that shows a member too, whose header has the link to it.
  const member = "css" in site.signed_in ? site.signed_in.path : undefined;
  return places.some(
    (place) =>
      place !== "" &&
      place !== member &&
      (path === place || path.startsWith(`${place}/`))
  );
};

/** What a look at a page a person may be signing in on asks for. */
export const signingInChecks = (site: Site) => ({
  ...checksFor(site),
  asks: asksOf(site),
  asks_name: ["input[type=email]", "input[type=tel]"],
  asks_text: ["input[type=text]"],
  signed_out: checksOf(site).signed_out,
});

/**
 * Whether the person is still signing in on the page seen: it asks for a name, a password or a
 * code, shows a security check or a visitor's sign, or is one the site has for that. Away from the
 * site's first origin any field to type in is enough. Not when the site shows them signed in there:
 * an account's own page can ask for a new password.
 */
const signingInOn = (site: Site, { matched, origin, path }: Probe) => {
  if (site.origins.includes(origin) && matched.includes("signed_in")) {
    return false;
  }
  const what = classify(matched);
  return (
    matched.includes("asks") ||
    matched.includes("signed_out") ||
    (what !== "fine" && what !== "signed_out") ||
    (origin === site.origins[0]
      ? stopsAt(site, path)
      : matched.includes("asks_name") || matched.includes("asks_text"))
  );
};

/** Where they are still signing in, or nothing: not known to be so when it cannot be seen. */
export const stillSigningIn = (tab: Tab, site: Site) =>
  tab.probe(signingInChecks(site)).pipe(
    Effect.map((seen) =>
      signingInOn(site, seen) ? `${seen.origin}${seen.path}` : undefined
    ),
    lookedAgain,
    Effect.orElseSucceed(constUndefined)
  );
