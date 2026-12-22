// How Firecrawl is reached and how a key is put on a request: everything connect needs to offer
// "Link Firecrawl key". Connect's README explains each field.
import { defineService } from "connect/service";

export const service = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://api.firecrawl.dev",
    key_check: { paths: ["/v2/team/credit-usage"] },
  },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  // Where a person gets the key, for connect's Connections page.
  connecting: {
    plans_url: "https://www.firecrawl.dev/pricing",
    key_from: {
      how: "In Firecrawl's dashboard, API Keys; copy the key that starts with fc-.",
      url: "https://www.firecrawl.dev/app/api-keys",
    },
  },
  id: "firecrawl",
  name: "Firecrawl",
});
