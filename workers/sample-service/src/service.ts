// How Sample Service signs people in and where its API lives: everything connect needs to offer
// "Connect Sample Service". Connect's README explains each field.
import { defineService } from "connect/service";

import { named } from "./contracts.ts";

export const service = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://api.example.com",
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
  ...named,
  // A request that says whose the key is. It is how connect tells two accounts apart and checks
  // that a key still works. Leave it out for an API that has none: the key is then linked
  // untested, and README.md and SKILL.md should not promise that a bad key is caught at linking.
  identity: { id: "id", name: "email", path: "/v1/me" },
});
