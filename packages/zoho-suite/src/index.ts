// The Zoho suite: one sign-in for every Zoho product a person turns on (People today; Mail, CRM,
// Projects and the others later), the way one Google account serves Gmail and Drive. A Zoho
// account lives in one data centre, and both its sign-in and its products' addresses are on that
// data centre's domain, so the data centre is the account's site in connect.
import type { Service } from "connect/contracts";

export { reads, writes } from "./marks.ts";

/** Zoho's data centres, by the domain each one's addresses end in. */
export const DATA_CENTRES = [
  "zoho.com",
  "zoho.eu",
  "zoho.in",
  "zoho.com.au",
  "zoho.jp",
  "zohocloud.ca",
  "zoho.sa",
  "zoho.com.cn",
  "zoho.uk",
  "zoho.ae",
  "zoho.sg",
] as const;

// https://www.zoho.com/accounts/protocol/oauth/sign-in-using-zoho.html
const IDENTITY_SCOPES = [
  "openid",
  "email",
  // Only to confirm an API 401 at /oauth/user/info with the same token.
  // https://www.zoho.com/accounts/protocol/oauth/web-apps/authorization.html
  "AaaServer.profile.READ",
];

const SITE = {
  example: "zoho.eu",
  kind: "host",
  name: `Your Zoho data centre: ${DATA_CENTRES.join(", ")}`,
} as const;

/**
 * A Zoho product's description, with Zoho's sign-in filled in. `host` is the product's own part
 * of its address (`people` for https://people.zoho.eu); `scopes` are the product's, spelled as
 * Zoho spells them (ZOHOPEOPLE.attendance.ALL).
 */
export const zoho = (product: {
  readonly id: string;
  readonly name: string;
  readonly host: string;
  readonly scopes: readonly string[];
  /** What it is for, in a few words, for connect's list of the suite's services. */
  readonly about: string;
  /** A product few accounts need: an import turns it on only when it names it. */
  readonly opt_in?: boolean;
}): Service => ({
  about: product.about,
  api: {
    base_url: `https://${product.host}.{site}`,
  },
  auth: {
    authorization_endpoint: "https://accounts.{site}/oauth/v2/auth",
    authorization_params: {
      // A refresh token comes only with offline access, and Zoho gives one only on a fresh
      // consent; without prompt=consent a second sign-in would come back without it.
      access_type: "offline",
      prompt: "consent",
    },
    // Connect binds the suite’s operator app to one regional issuer and token endpoint.
    client: { type: "operator" },
    issuer: "https://accounts.{site}",
    scope_separator: ",",
    scopes: [...IDENTITY_SCOPES, ...product.scopes],
    token_endpoint: "https://accounts.{site}/oauth/v2/token",
    type: "oauth2",
  },
  // Where whoever runs the engine registers the one Zoho client and where an account's data centre
  // is found, for connect's Connections page.
  connecting: {
    app_from: {
      how: "In your data centre’s Zoho API Console, add a Server-based Application. Copy the redirect URI shown here exactly. Use the client ID and secret for that data centre.",
      url: "https://api-console.zoho.com/",
    },
    site_from: {
      how: "Use your Zoho Accounts domain without the accounts prefix, for example zoho.eu in Europe or zohocloud.ca in Canada.",
      url: "https://help.zoho.com/portal/en/kb/accounts/manage-your-zoho-account/articles/data-center-for-zoho-account",
    },
  },
  id: product.id,
  identity: {
    confirm_url: "https://accounts.{site}/oauth/user/info",
    from: "id_token",
    id: "sub",
    issuer: "accounts.{site}",
    name: "email",
  },
  name: product.name,
  ...(product.opt_in === true ? { opt_in: true } : {}),
  site: SITE,
  suite: { id: "zoho", name: "Zoho" },
});
