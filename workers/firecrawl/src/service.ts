// How Firecrawl is reached and how a key is put on a request: everything connect needs to offer
// "Link Firecrawl key". Connect's README explains each field.
import { defineService } from "connect/service";

export const service = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://api.firecrawl.dev",
  },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  // Where a person gets the key, for connect's Connections page.
  connecting: {
    key_from: {
      how: "In Firecrawl's dashboard, API Keys; copy the key that starts with fc-.",
      url: "https://www.firecrawl.dev/app/api-keys",
    },
  },
  id: "firecrawl",
  // No identity: Firecrawl has no request that says whose a key is, so a key is linked untested
  // and two accounts are told apart by where their keys are kept. A refused key shows on the
  // first call, as SignInRequired.
  name: "Firecrawl",
});
