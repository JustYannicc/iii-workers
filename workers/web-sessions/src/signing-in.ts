// Whether the page a person is on is still part of signing in. iii never moves such a page.
import { Effect } from "effect";

import type { Probe, Tab } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { isOwn, speaksFor } from "./origin.ts";
import { checksFor, classify } from "./session.ts";
import { asksOf, checksOf, lookedAgain } from "./turned-away.ts";

const redirectsOf = (site: Site) =>
  "endpoint" in site.signed_in ? site.signed_in.redirects : undefined;

/** The pages the site stops a person at while they sign in, such as to approve it on a phone. */
const stopsAt = (site: Site, path: string) => {
  const { challenge = [], consent = [] } = redirectsOf(site) ?? {};
  return [...challenge, ...consent].some(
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
 * Whether the person is still signing in on the page seen: any page that is not the app's own (a
 * provider can wait for an approval on a phone and ask for nothing), and of the app's own one that
 * asks for a name, a password or a code, shows a security check or a visitor's sign, or is there
 * for signing in. Not where the site shows them signed in: an account's page can ask for a new
 * password.
 */
const signingInOn = (site: Site, { matched, origin, path }: Probe) => {
  if (speaksFor(site, origin) && matched.includes("signed_in")) {
    return false;
  }
  const what = classify(matched);
  return (
    !isOwn(site, origin) ||
    matched.includes("asks") ||
    matched.includes("asks_name") ||
    matched.includes("signed_out") ||
    (what !== "fine" && what !== "signed_out") ||
    onTheWay(site, path)
  );
};

/**
 * Whether such a page only waits, as for an approval on a phone: it is not the app's own, or one the
 * site stops a person at, and nothing on it is theirs to fill in. Moving it loses the approval.
 */
const waitsOn = (site: Site, { matched, origin, path }: Probe) =>
  (!isOwn(site, origin) || stopsAt(site, path)) &&
  !["asks", "asks_name", "asks_text", "signed_out"].some((what) =>
    matched.includes(what)
  ) &&
  classify(matched) === "fine";

/**
 * What page they are still signing in on, by its address and what it asks for, since every step
 * can have the same address; nothing when they are not. A page that cannot be seen counts as one:
 * a wrong guess costs one more press, a wrong move the sign-in.
 */
export const stillSigningIn = (tab: Tab, site: Site) =>
  tab.probe(signingInChecks(site)).pipe(
    Effect.map((seen) =>
      signingInOn(site, seen)
        ? {
            /**
             * Nobody is in there, whatever they press: a page that is not the app's own, one the
             * site stops them at, or one that asks for a password, a code or a security check. An
             * address asked for on the app's own page can be a newsletter's.
             */
            asks:
              !isOwn(site, seen.origin) ||
              stopsAt(site, seen.path) ||
              seen.matched.includes("asks") ||
              !["fine", "signed_out"].includes(classify(seen.matched)),
            page: [seen.origin, seen.path, ...seen.matched.toSorted()].join(
              " "
            ),
            waits: waitsOn(site, seen),
          }
        : undefined
    ),
    lookedAgain,
    Effect.orElseSucceed(() => ({ asks: true, page: "unseen", waits: false }))
  );
