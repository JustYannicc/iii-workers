import { defineService } from "connect/service";

/** Withings' numeric statuses that connect reports to the worker as a 401 on a JSON answer. */
export const TOKEN_REFUSED = ["100", "101", "102", "200", "401"];

export const service = defineService({
  api: {
    // The only origin the account's token is ever sent to.
    base_url: "https://wbsapi.withings.net",
    limits: {
      headers: [],
      published: "allows 120 requests a minute for all accounts together",
    },
    // The devices of the account: small, and there for every account. Withings answers a failure
    // with 200 too, and its own status 0 is what says it went through.
    // https://developer.withings.com/api-reference/#tag/user/operation/userv2-getdevice
    check: {
      accepted: { field: "status", values: ["0"] },
      path: "/v2/user",
      query: { action: "getdevice" },
    },
    // Withings answers a refused token with HTTP 200 and a numeric status in the body.
    token_refused: { field: "status", values: TOKEN_REFUSED },
  },
  auth: {
    authorization_endpoint:
      "https://account.withings.com/oauth2_user/authorize2",
    // Withings documents no PKCE check for this token endpoint, so its sign-in opens in a new tab,
    // never in iii's browser (developer.withings.com).
    checks_pkce: false,
    client: { type: "operator" },
    issuer: "https://account.withings.com",
    // The old refresh token expires once the new access token is used.
    rotating_refresh_tokens: true,
    scope_separator: ",",
    scopes: ["user.info", "user.metrics", "user.activity"],
    // Withings wraps its token answer: { status, body: { userid, access_token, … } }.
    token_endpoint: "https://wbsapi.withings.net/v2/oauth2",
    token_path: "body",
    type: "oauth2",
  },
  connecting: {
    app_from: {
      how: "Create a Public Health Data API app. Set Callback URL to the redirect URI shown here. Save the app, then enter its client ID and client secret here. Sign in to each Withings account separately.",
      url: "https://developer.withings.com/dashboard/",
    },
  },
  identity: { from: "withings", id: "body.userid" },
  id: "withings",
  vendor_reads: [
    "withings::measures::list",
    "withings::activity::list",
    "withings::sleep::list",
  ],
  vendor_sites: ["app.withings.com", "healthmate.withings.com"],
  name: "Withings",
});
