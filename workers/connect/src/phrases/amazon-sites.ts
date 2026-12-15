// What amazon-sites.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const amazonSitesPhrases = {
  "amazon-sites.sites-count":
    "auth.sites lists the stores requests go to: 1 to {{count}} hosts",
  "amazon-sites.sites-hosts":
    "auth.sites takes host names only, in lowercase, such as api.audible.com, and one it lists is not one",
  "amazon-sites.sites-twice": "auth.sites names a host twice",
  "amazon-sites.base-url":
    "api.base_url is the store a request naming no site goes to: one of auth.sites, as https://<site>",
  "amazon-sites.no-site":
    "an Amazon device sign-in lists its stores in auth.sites; it takes no site",
  "amazon-sites.no-identity":
    "an Amazon device sign-in is named by Amazon's customer; it takes no identity",
  "amazon-sites.no-inputs":
    "an Amazon device sign-in takes no api.inputs or api.captures: its requests go to stores whose paths an input is not bound to",
  "amazon-sites.own-suite":
    "an Amazon device sign-in is a suite of its own and is delivered to no worker",
  "amazon-sites.domain":
    "auth.domain is not one of Amazon's marketplaces, such as amazon.com or amazon.de",
  "amazon-sites.header-name": "auth.header is not a header name",
  "amazon-sites.header-carry":
    "the header auth.header names cannot carry a token",
  "amazon-sites.not-listed":
    "{{service}} sends requests only to the stores its auth.sites lists; the site named is not one of them",
  "amazon-sites.not-a-store":
    "The site named is not a store on the internet: an address, a name kept for near hosts, or this machine outside a proof against a stand-in",
  "amazon-sites.own-address": "The site named is connect's own address",
} as const satisfies Phrases<"amazon-sites">;
