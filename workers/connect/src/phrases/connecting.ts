// What connecting.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const connectingPhrases = {
  "connecting.adds-words":
    "connecting.adds is words, with no address in them and no full stop at the end",
  "connecting.at.app-from": "connecting.app_from",
  "connecting.at.new-app": "connecting.app_from.new_app",
  "connecting.at.key-from": "connecting.key_from",
  "connecting.at.site-from": "connecting.site_from",
  "connecting.not-its-page":
    "ends_early.at must be on the host the service's people sign in on, or the one connect knows the provider's settings on",
  "connecting.at.ends-early": "ends_early.at",
  "connecting.at.field": "a field's connecting.fields_from",
  "connecting.where": "{{at}} says where with url, how or both",
  "connecting.how-words": "{{at}}.how is words; an address goes in url",
  "connecting.url-https":
    "{{at}}.url is an https page with no user or password in it",
  "connecting.app-per-account":
    "connecting.app_per_account is for an OAuth app whoever runs the engine registers (auth.client of type operator)",
  "connecting.new-app-address":
    "connecting.app_from.new_app.url is the page alone; what it takes goes in query",
  "connecting.new-app-long":
    "connecting.app_from.new_app.query is longer than an address can be",
  "connecting.new-app-placeholder":
    "connecting.app_from.new_app.query stands in only the redirect_uri and scopes placeholders",
  "connecting.not-yet": "{{waiting}}",
  "connecting.not-yet-words":
    "connecting.not_yet is words, with no address in them",
  "connecting.redirect-in-words":
    "connecting.app_from.redirect_in is words, with no address in them and no full stop at the end",
  "connecting.part-of":
    "connecting.part_of names another service, not this one",
  "connecting.without-words":
    "connecting.without.has is a few words, with no address, no dot inside a word, no control character and no full stop at the end",
  "connecting.without-suite":
    "connecting.without is for a service whose sign-in no other service shares, not for one of a suite",
  "connecting.without-joined":
    "{{service2}} works in part without an account (connecting.without), so {{service}} cannot share its sign-in; if they are one worker's, register {{service2}} first",
  "connecting.without-adds":
    "connecting.without goes with connecting.adds, which says what an account adds",
  "connecting.without-part-of":
    "connecting.without is not for a service drawn on another one's row (connecting.part_of)",
  "connecting.without-read":
    "connecting.without.read names a function of the worker that registers the service",
  "connecting.without-declared":
    "connecting.without is for a service its own worker registers, not for a declared one",
  "connecting.fields-from-unasked":
    "connecting.fields_from names a field auth.fields does not ask for",
} as const satisfies Phrases<"connecting">;
