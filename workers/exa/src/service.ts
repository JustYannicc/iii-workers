// How Exa is reached and how a key is put on a request: everything connect needs to offer
// "Link Exa key".
// Connect's README explains each field.
import { defineService } from "connect/service";

export const exa = defineService({
  api: {
    // The only origin the account's key is ever sent to. check-public: allow Exa's public API
    base_url: "https://api.exa.ai",
    limits: {
      headers: [],
      published:
        "allows 10 searches a second on its Starter plan, and more on others",
    },
    // A page read that names no page. Exa looks at the key first: one it does not know gets 401
    // INVALID_API_KEY, and one it takes 400 INVALID_REQUEST_BODY for the missing `ids`, as a working
    // and a made-up key both showed. Told by status and tag alone: the message is worded otherwise
    // than in Exa's documentation. Exa prices a page read by the page, and this one names none.
    // https://exa.ai/docs/admin/error-codes, https://exa.ai/docs/admin/pricing
    check: {
      accepted: { field: "tag", values: ["INVALID_REQUEST_BODY"] },
      body: {},
      method: "POST",
      path: "/contents",
      status: 400,
    },
    // https://exa.ai/docs/admin/error-codes — INVALID_API_KEY is HTTP 401.
    key_check: { paths: ["/search", "/answer", "/contents"] },
  },
  // Exa takes its key in x-api-key; it also accepts Authorization: Bearer.
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  // Where a person gets the key, for connect's Connections page.
  connecting: {
    plans_url: "https://exa.ai/pricing",
    key_from: {
      how: "In Exa's dashboard, API Keys, then Create key.",
      url: "https://dashboard.exa.ai/api-keys",
    },
  },
  id: "exa",
  vendor_reads: ["exa::web::search", "exa::web::answer"],
  vendor_sites: ["exa.ai/search"],
  // No identity. Exa's only "whose is this key" request, the team under its Websets API, refuses
  // an ordinary key with the same 401 INVALID_API_KEY as a made-up one. Two keys are told apart by
  // the names the person gives them; api.check above is what shows that one works.
  name: "Exa",
});
