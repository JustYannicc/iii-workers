// The credentials Atlassian's answers carry, by names only credentials have: connect withholds them
// from every answer, for the sign-in and for the token.

/** Service Management's. */
export const DESK_WITHHELD = [
  // A JEC channel's API key, answered when a channel is created or read.
  "apiKey",
  // An Assets object's avatar comes with a media token that reads the file by itself.
  "mediaJwtToken",
  // An integration's or a sync's type-specific properties: a webhook's URL and headers, keys.
  "typeSpecificProperties",
  // Where a status page's subscribers are notified.
  "webhookEndpoint",
] as const;

/** Confluence's: v1 answers a page's body with a token that reads the page's files without the sign-in. */
export const WIKI_WITHHELD = ["mediaToken"] as const;
