// luma.com as web-sessions knows it: where it lives, the pages a run may visit, and how to tell
// the person is signed in. The site id is this worker's name, so only this worker acts on it.
// Its own JSON API is never called (endpoints: []): Luma's terms allow its publicly supported
// interfaces, and its pages are one.
import { defineSite } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };

export const luma = defineSite({
  endpoints: [],
  id: manifest.name,
  name: "Luma",
  origins: ["https://luma.com"],
  // An event or calendar link (/event/evt-…, /calendar/cal-…) redirects to its page (/<slug>).
  pages: ["/*", "/event/*", "/calendar/*", "/check-in/*", "/home"],
  // Signed out, /home offers "Sign In"; signed in it shows the person's events and their menu.
  signed_in: { css: "a[href='/settings'], a[href^='/user/']", path: "/home" },
  trouble: {
    // Stripe's 3-D Secure frame, and its "confirm in your app" step.
    payment_confirmation: [
      "iframe[name^='__privateStripeFrame'][src*='three-ds']",
      "iframe[src*='hooks.stripe.com/3d_secure']",
    ],
  },
});
