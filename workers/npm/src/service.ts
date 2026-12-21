import { defineService } from "connect/service";

import { named } from "./contracts.ts";

export const service = defineService({
  ...named,
  api: { base_url: "https://registry.npmjs.org" },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  connecting: {
    key_from: {
      how: "In npm, open Access Tokens under your profile and create a short-lived granular token. Choose read-only access for the smallest package selection. Leave write access and two-factor bypass off.",
      url: "https://docs.npmjs.com/creating-and-viewing-access-tokens/",
    },
  },
  identity: { id: "username", name: "username", path: "/-/whoami" },
});
