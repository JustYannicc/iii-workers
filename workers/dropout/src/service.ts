import { defineService } from "connect/service";

import manifest from "../package.json" with { type: "json" };
import { storefront } from "./site.ts";

export const web = defineService({
  api: { base_url: storefront },
  auth: { site: manifest.name, type: "web_session" },
  id: manifest.name,
  name: "Dropout",
  vendor_site: "https://www.dropout.tv",
});
