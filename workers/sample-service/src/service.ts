// How Sample Service signs people in and where its API lives: everything connect needs to offer
// "Connect Sample Service". Connect's README explains each field.
import { defineService } from "signalbox-connect/service";

export const service = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://api.example.com",
  },
  // A key the person already has: they pick where it is kept in the secret store on connect's
  // page, and connect puts it on each request. In a header as here, or in the query:
  // `{ in: "query", name: "api_key", type: "api_key" }` (`prefix` is optional). For a service
  // people sign in to, use `type: "oauth2"`, or a suite from `suites` in signalbox-connect/service.
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  id: "sample-service",
  // A request that says whose the key is. It is how connect tells two accounts apart and checks
  // that a key still works. Leave it out for an API that has none: the key is then linked
  // untested, and README.md and SKILL.md should not promise that a bad key is caught at linking.
  identity: { id: "id", name: "email", path: "/v1/me" },
  name: "Sample Service",
});
