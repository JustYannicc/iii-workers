// How Example signs people in and where its API lives: everything connect needs to offer
// "Connect Example". Connect's README explains each field.
import { defineService } from "signalbox-connect/service";

export const service = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://api.example.com",
  },
  // A key the person already has: they pick where it is kept in the secret store on connect's
  // page, and connect puts it on each request. For a service people sign in to, use
  // `type: "oauth2"`, or a suite from `suites` in signalbox-connect/service.
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  id: "example",
  // A request that says whose the key is. It is how connect tells two accounts apart and checks
  // that a key still works.
  identity: { id: "id", name: "email", path: "/v1/me" },
  name: "Example",
});
