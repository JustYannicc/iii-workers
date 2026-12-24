// Every path that is never read, whatever way a call comes to it: as the path it gives, or as the
// one Zendesk redirects it to. redirects.test.ts goes through both.

/** Paths of a credential, with every ending and in every case. */
export const CREDENTIALS = [
  "/api/v2/api_tokens.json",
  "/api/v2/api_tokens.xml",
  "/api/v2/api_tokens.json.json",
  "/api/v2/oauth/clients.json",
  "/api/v2/oauth/tokens.json",
  "/api/v2/oauth/tokens/current.json",
  "/api/v2/webhooks/1/signing_secret",
  "/api/v2/webhooks/01H/signing_secret",
  "/api/v2/webhooks/1/signing_secret.xml",
  "/api/v2/help_center/integration/token",
  "/api/v2/help_center/integration/token.json",
  "/api/v2/Help_Center/integration/token.x",
  "/api/v2/help_center/en-us/integration/token",
  "/api/v2/help_center.json/integration/token",
  "/api/v2/help_center/integration.json/token",
] as const;

/** Paths in another form than the one Zendesk's reference has, and those of no API at all. */
export const NO_PATHS = [
  "/access/x",
  "/api/v2",
  "/api/v2/",
  "/api/v2/%6Fauth/clients.json",
  "/api/v2//groups.json",
  "/api/v2/groups%2F1.json",
  "/api/v2/x/..%2Foauth/tokens.json",
  "/hc/en-us",
  "/oauth/tokens",
] as const;
