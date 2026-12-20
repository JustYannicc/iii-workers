// What media.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const mediaPhrases = {
  "media.oauth-only":
    "api.media_origins is for a service people sign in to with OAuth, whose token goes there",
  "media.not-with-discovered":
    "api.media_origins does not go with api.discovered",
  "media.most": "api.media_origins lists {{count}} origins; at most {{count2}}",
  "media.not-an-origin":
    "api.media_origins takes exact HTTPS origins only (scheme and host, no port, path, user or wildcard), and one it lists is not one",
  "media.twice": "api.media_origins lists one origin twice",
  "media.is-base-url":
    "api.media_origins lists api.base_url's own origin, where requests go already",
  "media.plain-door":
    "{{service}}: a request to a media origin goes through connect::request",
  "media.no-such-origin":
    "{{service}} declares no such media origin in api.media_origins",
  "media.get-bytes":
    "{{service}}: a request to a media origin is a GET with answer base64",
  "media.nothing-sent":
    "{{service}}: a request to a media origin sends nothing but its path: no body, bytes or query",
  "media.one-place":
    "{{service}}: a request to a media origin goes there alone, with no target, site or role",
  "media.template":
    "{{service}}: a request to a media origin names its path as a template with params, so the path stays off traces",
} as const satisfies Phrases<"media">;
