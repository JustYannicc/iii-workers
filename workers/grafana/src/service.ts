// How Grafana is reached and whose a token is: everything connect needs to offer "Connect
// Grafana". Every Grafana has its own address, a Grafana Cloud stack (your-stack.grafana.net) or
// one run by its owner (grafana.example.com), so the address is the account's: connect asks for
// it when the token is linked and fills it in for {site}. Connect's README explains each field.
import { defineService } from "signalbox-connect/service";

export const grafana = defineService({
  api: {
    // Filled with the account's own address. The only origin its token is ever sent to.
    base_url: "https://{site}",
  },
  // A service account token (glsa_…), picked from the secret store on connect's page and sent as
  // a bearer token. Grafana decides what it may see from the service account's role.
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  id: "grafana",
  // Grafana answers who the token belongs to, a user or a service account, with its login
  // (sa-1-agents for a service account) and name. It also proves the address is a Grafana.
  identity: { id: "login", name: "name", path: "/api/user" },
  name: "Grafana",
  site: {
    example: "your-stack.grafana.net",
    kind: "host",
    name: "Your Grafana's address",
  },
});
