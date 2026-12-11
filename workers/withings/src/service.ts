// How Withings signs people in and where its API lives: everything connect needs to offer
// "Connect Withings". Connect's README explains each field; README.md's "Needs from Connect" says
// where Withings differs from what connect can describe today.
import { defineService } from "connect/service";

/** Withings' statuses that mean the token was refused: connect renews it, then asks the person. */
export const TOKEN_REFUSED = ["100", "101", "102", "200", "401"];

export const service = defineService({
  api: {
    // The only origin the account's token is ever sent to.
    base_url: "https://wbsapi.withings.net",
    // Withings answers a refused token with HTTP 200 and a numeric status in the body.
    token_refused: { field: "status", values: TOKEN_REFUSED },
  },
  auth: {
    authorization_endpoint:
      "https://account.withings.com/oauth2_user/authorize2",
    client: { type: "operator" },
    issuer: "https://account.withings.com",
    // A new refresh token comes with every renewal; the old one dies soon after.
    rotating_refresh_tokens: true,
    scope_separator: ",",
    scopes: ["user.info", "user.metrics", "user.activity"],
    // Withings wraps its token answer: { status, body: { access_token, … } }.
    token_endpoint: "https://wbsapi.withings.net/v2/oauth2",
    token_path: "body",
    type: "oauth2",
  },
  id: "withings",
  // Withings has no who-am-I for public apps: the person is the token answer's userid, which
  // connect cannot read today. The device list is the closest: it checks the token, and the first
  // device's hashed id tells two people apart as long as each has a device (see README).
  identity: {
    id: "body.devices.0.hash_deviceid",
    name: "body.devices.0.model",
    path: "/v2/user?action=getdevice",
  },
  name: "Withings",
});
