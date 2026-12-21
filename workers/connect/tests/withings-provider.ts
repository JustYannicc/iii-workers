import type { OAuthService } from "../src/contracts.ts";

export const service: OAuthService = {
  api: { base_url: "https://wbsapi.withings.net" },
  auth: {
    authorization_endpoint:
      "https://account.withings.com/oauth2_user/authorize2",
    checks_pkce: false,
    client: { type: "operator" },
    issuer: "https://account.withings.com",
    rotating_refresh_tokens: true,
    scope_separator: ",",
    scopes: ["user.info", "user.metrics", "user.activity"],
    token_endpoint: "https://wbsapi.withings.net/v2/oauth2",
    token_path: "body",
    type: "oauth2",
  },
  connecting: {
    app_from: {
      url: "https://developer.withings.com/dashboard/",
      how: "Use the redirect URI as the Callback URL.",
    },
  },
  id: "withings",
  identity: { from: "withings", id: "body.userid" },
  name: "Withings",
};
