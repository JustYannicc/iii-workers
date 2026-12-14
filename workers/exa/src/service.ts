// How Exa is reached and whose a key is: everything connect needs to offer "Link Exa key".
// Connect's README explains each field.
import { defineService } from "connect/service";

export const exa = defineService({
  api: {
    // The only origin the account's key is ever sent to. check-public: allow Exa's public API
    base_url: "https://api.exa.ai",
  },
  // Exa takes its key in x-api-key; it also accepts Authorization: Bearer.
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  // Where a person gets the key, for connect's Connections page.
  connecting: {
    key_from: {
      how: "In Exa's dashboard, API Keys, then Create key.",
      url: "https://dashboard.exa.ai/api-keys",
    },
  },
  id: "exa",
  // The team the key belongs to. It names the account on connect's page, keeps two keys of one
  // team from being linked twice, and is the daily check that the key still works. It lives
  // under the Websets API on the same origin; it reads the team and searches nothing.
  identity: { id: "id", name: "name", path: "/websets/v0/teams/me" },
  name: "Exa",
});
