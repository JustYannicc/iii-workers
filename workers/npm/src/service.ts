// How npm is reached and whose a token is: everything connect needs to offer "Connect npm".
// Connect's README explains each field.
import { defineService } from "connect/service";

import { named } from "./contracts.ts";

export const service = defineService({
  ...named,
  vendor_reads: ["npm::packages::get", "npm::packages::list"],
  vendor_sites: ["www.npmjs.com"],
  api: { base_url: "https://registry.npmjs.org", limits: "none" },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  // A token that can do what its owner can: publish without a two-factor code each time, which a
  // person's approval of the exact release stands in for here. npm lets nobody but the person make
  // the next one, and a token that writes lives 90 days at most. npm means to end every token like
  // this on 28 February 2027: from then on it takes one that may only stage.
  connecting: {
    key_from: {
      how: "On npm, choose Generate New Token. Tick Bypass two-factor authentication, choose All Packages with Read and write (publish and stage), and set the expiration to 90 days, the longest npm allows.",
      url: "https://www.npmjs.com/settings/~/tokens",
    },
  },
  // npm's code for a token that may only stage a release, never publish it.
  errors: { at: ["/code", "/error"], codes: ["E_STAGE_REQUIRED"] },
  lasts: {
    at_most: true,
    days: 90,
    instead:
      "From then on npm means to let a token only stage a release, which you publish on its site.",
    until: "2027-02-28",
  },
  identity: { id: "username", name: "username", path: "/-/whoami" },
});
