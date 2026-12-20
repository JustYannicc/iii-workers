// How Exa is reached and how a key is put on a request: everything connect needs to offer
// "Link Exa key".
// Connect's README explains each field.
import { defineService } from "connect/service";

export const exa = defineService({
  api: {
    // The only origin the account's key is ever sent to. check-public: allow Exa's public API
    base_url: "https://api.exa.ai",
    // https://docs.exa.ai/reference/error-codes — INVALID_API_KEY is HTTP 401.
    key_check: { paths: ["/search", "/answer", "/contents"] },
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
  // No identity. Exa's only "whose is this key" request, the team under its Websets API, refuses
  // an ordinary key with the same 401 INVALID_API_KEY as a made-up one, and every other request
  // spends credits or answers a made-up key and a real one alike, so no request tells a working
  // key from a refused one for free. A key is linked untested, two keys are told apart by the
  // names the person gives them, and a refused key shows on its first call, as SignInRequired.
  name: "Exa",
});
