// How Vercel is reached and whose a key is: everything connect needs to offer "Link Vercel key".
// Connect's README explains each field.
import { defineService } from "connect/service";

export const vercel = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://api.vercel.com",
    // GET /v2/user with a made-up token returns 403. Only this flag says the token itself
    // is wrong: a token without access can get the same status.
    token_refused: { field: "error.invalidToken", values: ["true"] },
    // When Vercel answered, by its own clock: what the events go on from (team-deployments.ts).
    pass_headers: ["date"],
    // The usual headers, which name no window: Vercel has a limit for each kind of request.
    // https://vercel.com/docs/limits
    limits: {
      headers: [
        {
          counts: "one_kind",
          limit: "x-ratelimit-limit",
          name: "requests",
          remaining: "x-ratelimit-remaining",
          resets: "x-ratelimit-reset",
        },
      ],
    },
    // Secrets Vercel puts in its answers, which no function here returns and connect drops
    // before they leave it: environment variable values (`value`, and `vsmValue`, `legacyValue`
    // and `encryptedValue` beside it), deploy hook addresses, which deploy on a bare POST
    // (`deployHooks`), and a project's automation bypass secrets, the keys of `protectionBypass`.
    withhold: [
      "value",
      "vsmValue",
      "legacyValue",
      "encryptedValue",
      "deployHooks",
      "protectionBypass",
    ],
  },
  // A Vercel access token the person created and keeps in the secret store, sent as a bearer.
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  // Where a person gets the token, for connect's Connections page. A project-scoped token cannot
  // be linked: Vercel refuses it the user lookup connect checks a token with.
  connecting: {
    key_from: {
      how: "Switch the dashboard to your personal account, then Account Settings, Tokens, Create. Choose the scope Full Account and the expiration No Expiration.",
      url: "https://vercel.com/account/tokens",
    },
  },
  id: "vercel",
  vendor_reads: ["vercel::projects::list", "vercel::deployments::list"],
  vendor_sites: ["vercel.com"],
  // Whose the key is, and the health check. Vercel answers a bad or expired token with 403.
  // Vercel user ids mix upper and lower case letters and digits over 24 characters.
  // https://vercel.com/docs/rest-api/reference/endpoints/user/get-the-user
  identity: {
    id: "user.id",
    name: "user.email",
    opaque_id: true,
    path: "/v2/user",
  },
  name: "Vercel",
});
