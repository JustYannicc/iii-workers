import { defineService } from "connect/service";

import manifest from "../package.json" with { type: "json" };
import { storefront } from "./site.ts";

export const web = defineService({
  api: { base_url: storefront },
  auth: { site: manifest.name, type: "web_session" },
  id: manifest.name,
  // Until its lists have been read once with a real account.
  name: "Dropout (lists untried with a real account)",
  vendor_site: "https://www.dropout.tv",
});
