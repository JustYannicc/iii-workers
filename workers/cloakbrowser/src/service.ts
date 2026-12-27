// The CloakBrowser row on connect's Connections page: a key row whose key connect hands to this
// worker as the secret CLOAKBROWSER_LICENSE_KEY, the one the `license_key` setting names by
// default. connect hands it over by its delivery rules (the operator lists this worker for the
// service in CONNECT_DELIVER_TO, a person allows it). An operator who declares the row instead
// (connect-entry.json beside this worker, in CONNECT_DESCRIPTIONS_FILE) has the key copied there
// as it is pasted, held to CloakHQ's key shape; connect then keeps the declaration and refuses
// this registration, saying so once in this worker's log.
import { defineService } from "connect/service";

export const LICENCE_SECRET = "CLOAKBROWSER_LICENSE_KEY";

export const cloakbrowser = defineService({
  api: {
    // check-public: allow CloakHQ's public download host
    base_url: "https://cloakbrowser.dev",
    limits: {
      headers: [],
      published:
        "allows as many browsers at once as the plan gives, one without a plan",
    },
  },
  // CloakHQ takes the key as a bearer token on its downloads. No request of connect's can tell a
  // working key from a refused one without spending a download, so a key is linked untested.
  // CloakBrowser itself checks it with CloakHQ at every launch and exits with 77 when the key is
  // invalid, expired or missing: connect asks the browser how the last launch went.
  auth: {
    checked_by: {
      browser: { provider: "cloakbrowser", refused_exits: [77] },
    },
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  connecting: {
    key_from: {
      how: "Paste your CloakBrowser licence key, the one that starts with cb_, from CloakHQ's email or your account there.",
      // check-public: allow CloakHQ's public site
      url: "https://cloakbrowser.dev",
    },
  },
  deliver: { secret: LICENCE_SECRET, worker: "cloakbrowser" },
  id: "cloakbrowser",
  name: "CloakBrowser",
});
