import { defineService } from "connect/service";
import { defineSite } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };

const home = "https://www.sbb.ch";
// The bare address is an empty page whose script moves on to a language. Check on one directly.
const checkPage = "/en";
const visitorButton = 'sbb-header-button[data-testid="login"]';

// The person signs in by hand. Keep only SBB's session after the SwissPass handoff.
export const site = defineSite({
  endpoints: [],
  id: manifest.name,
  name: "SBB",
  origins: [home],
  pages: ["/", checkPage],
  // The header draws this menu once the page holds the person's token, in every language, and a
  // sign-in button without an id until then.
  signed_in: {
    css: "sbb-header-button#user-menu-trigger",
    path: checkPage,
    signed_out: visitorButton,
  },
  // It leads to SwissPass, at an address made for each sign-in.
  sign_in_start: { click: visitorButton, path: checkPage },
});

export const web = defineService({
  api: { base_url: home },
  auth: { site: site.site.id, type: "web_session" },
  id: site.site.id,
  name: "SBB",
});
