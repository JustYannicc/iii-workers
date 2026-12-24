// How a LinkedIn account is added: Connect keeps it, as the `web_session` service of the site's own
// id, which is this worker's name, as Connect requires of a site's service. web-sessions keeps the
// session and acts on the pages; Connect sends nothing to LinkedIn. LinkedIn has no API for a
// member's own profile, so the site's suite is this one service.
import { defineService } from "connect/service";

import manifest from "../package.json" with { type: "json" };

export const web = defineService({
  // Connect sends nothing to it: web-sessions drives the site's pages.
  api: {
    base_url: "https://www.linkedin.com",
    limits: {
      headers: [],
      published:
        "limits searches and profile views each month without a number",
    },
  },
  auth: { site: manifest.name, type: "web_session" },
  id: manifest.name,
  name: "LinkedIn",
});
