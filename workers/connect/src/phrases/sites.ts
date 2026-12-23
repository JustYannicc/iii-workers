// What sites.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const sitesPhrases = {
  "sites.go-together":
    "addresses with {site} and a site description go together",
  "sites.region":
    "site.region goes with an Identity Center sign-in, and it needs one",
  "sites.region-in-base":
    "an Identity Center sign-in writes {region} in api.base_url",
  "sites.issuer": "an issuer must hold {site} when its endpoints do",
  "sites.token-issuers":
    "every issuer in a list must hold {site} when accounts have one",
  "sites.example": "site.example is not a {{kind}}",
  "sites.kind.host": "host",
  "sites.kind.label": "label",
  "sites.another-address": "another address",
  "sites.another-site": "another site",
  "sites.kept-elsewhere":
    "This account is connected to another {{suite}} site. An account at another site needs a name of its own, or Add another account.",
  "sites.say-which": "Say which {{suite}} site to connect.",
  "sites.not-a-site": "{{suite}} does not know that site.",
} as const satisfies Phrases<"sites">;
