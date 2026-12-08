// How Vercel is reached and whose a key is: everything connect needs to offer "Link Vercel key".
// Connect's README explains each field.
import { defineService } from "signalbox-connect/service";

export const vercel = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://api.vercel.com",
    // Vercel puts environment variable values in several answers (a project's `env`, the env
    // list), and deploy hook addresses, which deploy on a bare POST, in a project's `link`. No
    // function here returns them, and connect drops them before they leave it.
    withhold: ["value", "deployHooks"],
  },
  // A Vercel access token the person created and keeps in the secret store, sent as a bearer.
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  id: "vercel",
  // Whose the key is, and the health check. Vercel answers a bad or expired token with 403.
  identity: { id: "user.id", name: "user.email", path: "/v2/user" },
  name: "Vercel",
});
