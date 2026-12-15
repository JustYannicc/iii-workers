import { defineService } from "connect/service";
import { defineSite } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };

const home = "https://www.sbb.ch";

// The person signs in by hand. Keep only SBB's session after the SwissPass handoff.
export const site = defineSite({
  endpoints: [],
  id: manifest.name,
  name: "SBB",
  origins: [home],
  pages: ["/"],
  // In SBB's Lyne home examples only the signed-in header has a user menu.
  signed_in: { css: "sbb-header-button#user-menu-trigger", path: "/" },
});

export const web = defineService({
  api: { base_url: home },
  auth: { site: site.site.id, type: "web_session" },
  id: site.site.id,
  name: "SBB (SwissPass sign-in only)",
});
