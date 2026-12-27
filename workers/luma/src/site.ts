// luma.com as web-sessions knows it: where it lives, the pages a run may visit, and how to tell
// the person is signed in. The site id is this worker's name, so only this worker acts on it.
// Its own JSON API is never called (endpoints: []): Luma's terms allow its publicly supported
// interfaces, and its pages are one.
import { defineSite } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };

/** A stand-in on this machine: the only origin LUMA_SITE_ORIGIN may move the site to. */
const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/u;

/**
 * For a proof against a stand-in only: LUMA_SITE_ORIGIN, from the machine's environment (never a
 * setting, which any caller of configuration::set could change), moves the site to a loopback
 * origin, which web-sessions takes only with WEB_SESSIONS_ALLOW_LOOPBACK=1. Any other value is
 * ignored, so it can never move luma.com's site to another public host.
 */
export const originFrom = (asked: string | undefined) => {
  const standIn =
    asked !== undefined && LOOPBACK.test(asked) ? asked : undefined;
  return {
    /** A value that was not a loopback origin, and so was ignored. */
    ignored:
      asked !== undefined && asked !== "" && standIn === undefined
        ? asked
        : undefined,
    origin: standIn ?? "https://luma.com",
  };
};

const site = originFrom(process.env.LUMA_SITE_ORIGIN);
/** A LUMA_SITE_ORIGIN that was not a loopback origin, and so was ignored. */
export const ignoredOrigin = site.ignored;

export const luma = defineSite({
  endpoints: [],
  id: manifest.name,
  name: "Luma",
  origins: [site.origin],
  // An event or calendar link (/event/evt-…, /calendar/cal-…) redirects to its page (/<slug>).
  pages: ["/*", "/event/*", "/calendar/*", "/check-in/*", "/home"],
  // The home page's own link to it lies under the banner of the person's tab.
  sign_in_start: { path: "/signin" },
  // Signed out, /home offers "Sign In". Signed in, its header has the round button of the person's
  // account menu instead. The menu's own links (settings, their profile) are on the page only while
  // it is open. Read from the site's public scripts on 27 December 2026.
  signed_in: {
    css: "button.avatar-wrapper[aria-expanded]",
    path: "/home",
    signed_out: "a[href^='/signin']",
  },
  trouble: {
    // Stripe's 3-D Secure frame, and its "confirm in your app" step.
    payment_confirmation: [
      "iframe[name^='__privateStripeFrame'][src*='three-ds']",
      "iframe[src*='hooks.stripe.com/3d_secure']",
    ],
  },
});
