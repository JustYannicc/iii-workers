// Migros's `web_session` service in Connect, of the site's own id: where the person's Migros
// accounts are kept and where they connect one, on Connect's page. Connect sends nothing to it;
// web-sessions acts on the shop's pages for the account.
import { defineService } from "connect/service";

import { SITE } from "../route.ts";
import { site } from "./site.ts";

export const webService = defineService({
  api: { base_url: SITE },
  auth: { site: site.site.id, type: "web_session" },
  id: site.site.id,
  // The row on Connect's page says what connecting gives for now (README, "Routes and what is
  // confirmed").
  name: "Migros (search only - no account needed)",
});
