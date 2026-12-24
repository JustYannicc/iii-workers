// How Sample Service signs people in and where its API lives: everything connect needs to offer
// "Connect Sample Service". Connect's README explains each field.
import { defineService } from "connect/service";

import { named } from "./contracts.ts";

export const service = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://api.example.com",
    // What the service publishes of its limits, for the Connections page. Connect reads it from
    // answers this worker gets anyway: the service's own headers as here, or figures in an answer's
    // body (answers). A service that sends the usual x-ratelimit-* or ratelimit-* headers gives {},
    // one whose answers never say what is left gives headers: [] and published, such as
    // allows 100 requests a minute, and one that publishes no limit gives "none".
    limits: {
      headers: [
        {
          every_seconds: 3600,
          limit: "x-quota-limit",
          name: "requests",
          remaining: "x-quota-remaining",
          resets: "x-quota-reset",
        },
      ],
    },
  },
  // A key the person already has: they pick where it is kept in the secret store on connect's
  // page, and connect puts it on each request. In a header as here, or in the query:
  // `{ in: "query", name: "api_key", type: "api_key" }` (`prefix` is optional). For a service
  // people sign in to, use `type: "oauth2"`, or a suite from `suites` in connect/service.
  // An API whose clients get their own tokens (Tailscale) is `type: "client_credentials"`; a
  // service at each account's own address (Zendesk, self-hosted GitLab) writes `{site}` in its
  // addresses and adds `site`. Connect's README, "A service at each account's own address, or
  // with clients of its own", has both worked through.
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  // What the Connections page tells a person: where the key is made (an https page, what to do
  // there, or both). A sign-in through an OAuth app whoever runs the engine registers says
  // app_from, an address each account gives says site_from; one that cannot be connected yet says
  // not_yet with what it waits for, and the page offers no form.
  connecting: {
    key_from: {
      how: "Settings, then API keys, then Create key.",
      url: "https://example.com/settings/keys",
    },
  },
  // The service's machine error codes a function may branch on, and where its refusals put them
  // (a JSON pointer). A refusal carries one of these as `code`, any other as `other`; never the
  // service's own message, which may echo what the request carried.
  errors: { at: "/error/code", codes: ["item_not_found", "out_of_stock"] },
  ...named,
  // A request that says whose the key is. It is how connect tells two accounts apart and checks
  // that a key still works. An API that has none gives api.check instead, a small read that needs
  // the key and changes nothing (check: { path: "/v1/items", query: { limit: "1" } }): an account
  // shows as connected only after one of the two went through.
  identity: { id: "id", name: "email", path: "/v1/me" },
  // The vendor's public home page, which connect fetches the row's icon from: for a service
  // service-logos has no mark for (packages/service-logos/README.md). Leave it out when it has.
  vendor_site: "https://example.com/",
});
