// The Atlassian suite: one sign-in at Atlassian serves Jira, Confluence and Jira Service
// Management, each a service of its own that asks only for its own scopes. Every product's API
// lives under one origin, api.atlassian.com; the site is a path segment (/ex/jira/<cloud id>/…),
// so one account reaches every site its person can, and the site is chosen per call.
import type { Service } from "connect/service";

/** The one origin every product's API, the site list and the who-am-I live under. */
export const ATLASSIAN_API = "https://api.atlassian.com";
const ATLASSIAN_AUTH = "https://auth.atlassian.com";

// A stand-in for Atlassian on this machine (http://127.0.0.1:<port>), serving the sign-in, the
// API and the who-am-I at one address, for proving the workers on an engine with no real account.
// Connect sends tokens only to the origin an account was connected for, so an account connected
// to a stand-in never reaches Atlassian, and the other way round. Never set where people sign in.
export const standIn = process.env.ATLASSIAN_STAND_IN;
const api = standIn ?? ATLASSIAN_API;
const auth = standIn ?? ATLASSIAN_AUTH;

// What every product needs besides its own scopes: who signed in, and a refresh token.
export const SUITE_SCOPES: readonly string[] = ["read:me", "offline_access"];

/**
 * Sent with every request for every product; none is a credential. Atlassian takes an upload only
 * with X-Atlassian-Token: no-check, its guard against forms posted from other sites.
 */
export const HEADERS = {
  "X-Atlassian-Token": "no-check",
  // Service Management's experimental calls answer only with it; ignored elsewhere.
  "X-ExperimentalApi": "opt-in",
} as const;

/** The products' path segment under /ex/, as Atlassian spells it. */
/** The service of an account that is an API token, and its suite: what CONNECT_SENDERS names. */
export const TOKEN_SERVICE = "atlassian-token";

export type Product = "jira" | "confluence";

/**
 * A product's description for connect. The OAuth app is the operator's (Atlassian lets no app
 * register itself for its REST APIs), registered once at developer.atlassian.com with every
 * product's scopes; each product's sign-in asks for its own.
 */
export const atlassian = (product: {
  readonly id: string;
  readonly name: string;
  /** What it is for, in a few words, for connect's list of the suite's services. */
  readonly about: string;
  readonly scopes: readonly string[];
  /**
   * Asked for beside `scopes`, and done without: an account signed in before they were asked for
   * goes on working, and what needs one asks its person to sign in again (`grantedLater`).
   * By Atlassian's guide a sign-in may only ask for scopes its app has.
   */
  readonly more_scopes?: readonly string[];
}): Service => ({
  about: product.about,
  // One token serves every product (token.ts).
  accounts_in: [TOKEN_SERVICE],
  api: {
    base_url: api,
    // Points an hour, of the OAuth app everybody here signs in through. Atlassian leaves out what is
    // left while there is plenty, and names its bursts of a second beside them, which are not read.
    // https://developer.atlassian.com/cloud/jira/platform/rate-limiting/
    limits: {
      headers: [
        {
          counts: "all_accounts",
          field: "ratelimit",
          policy: "ratelimit-policy",
          unit: "points",
        },
        {
          counts: "all_accounts",
          field: "beta-ratelimit",
          policy: "beta-ratelimit-policy",
          unit: "points",
        },
      ],
    },
  },
  auth: {
    authorization_endpoint: `${auth}/authorize`,
    // audience names the API the token is for; prompt=consent is how Atlassian's consent page
    // asks again, which turning on a second product needs.
    authorization_params: { audience: "api.atlassian.com", prompt: "consent" },
    client: { type: "operator" },
    issuer: auth,
    // Atlassian replaces the refresh token at every renewal.
    rotating_refresh_tokens: true,
    ...(product.more_scopes !== undefined && {
      more_scopes: product.more_scopes,
    }),
    scopes: [...SUITE_SCOPES, ...product.scopes],
    token_endpoint: `${auth}/oauth/token`,
    type: "oauth2",
  },
  // Where whoever runs the engine registers the one Atlassian app, for the Connections page.
  connecting: {
    app_from: {
      how: "Create, then OAuth 2.0 integration. Permissions: add User identity and each product's API; at each, Configure, then Edit Scopes in both tabs, Classic scopes and Granular scopes, for all its README lists. Authorization, OAuth 2.0 (3LO): the address shown here as Callback URL. ID and secret: Settings.",
      redirect_in:
        "Authorization, then Configure next to OAuth 2.0 (3LO), then Callback URL",
      url: "https://developer.atlassian.com/console/myapps/",
    },
  },
  id: product.id,
  // The Atlassian account behind the sign-in, the same for every product.
  identity: {
    id: "account_id",
    name: "email",
    url: `${api}/me`,
  },
  name: product.name,
  suite: { id: "atlassian", name: "Atlassian with an app of your own" },
});
