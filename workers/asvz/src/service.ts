// How ASVZ is reached through connect: the member signed in on ASVZ's own pages, a `web_session`
// service. web-sessions keeps the session and makes the calls; connect keeps the account, with its
// name and default. Its id is the site's, which is this worker's name, as connect requires of a
// site's service.
import { defineService } from "connect/service";

import { SIGN_IN_UNAVAILABLE } from "./failures.ts";
import { SITE_ID } from "./site.ts";

export const web = defineService({
  // Connect sends nothing to it: web-sessions calls the member app.
  api: { base_url: "https://schalter.asvz.ch" },
  auth: { site: SITE_ID, type: "web_session" },
  connecting: { not_yet: SIGN_IN_UNAVAILABLE },
  id: SITE_ID,
  name: "ASVZ (signed in on schalter.asvz.ch)",
});
