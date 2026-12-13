// How Beeper Desktop's API is reached: an account of connect, with the access token Beeper
// Desktop makes (Settings → Integrations) kept in iii's secret store and the address of that
// Beeper Desktop as the account's site. Connect puts the token on each request, sends it only to
// that address, and never hands it to this worker.
import { defineService } from "connect/service";

export const service = defineService({
  // Beeper Desktop answers on its own machine. Connect sends credentials over HTTPS only, so the
  // site is an HTTPS address in front of it, such as Tailscale Serve's name for that machine.
  api: { base_url: "https://{site}" },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  id: "beeper",
  name: "Beeper",
  site: {
    example: "beeper.example.com",
    kind: "host",
    name: "Beeper Desktop address",
  },
});
