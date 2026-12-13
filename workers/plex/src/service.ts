// Plex is two places a person's token works: their own Plex Media Server, reached at an address
// of their own (a host name served over HTTPS; on a tailnet, the machine's tailnet name, with a
// port when connect is in that tailnet), and their Plex account at plex.tv, where the watchlist
// lives. Connect holds one account for each; both are linked with the same token, kept once in
// the secret store.
import { defineService } from "connect/service";

/** The person's Plex Media Server. */
export const server = defineService({
  api: {
    base_url: "https://{site}",
    // The server's own account record carries a token: never handed on.
    withhold: ["authToken"],
  },
  auth: { in: "header", name: "X-Plex-Token", type: "api_key" },
  id: "plex",
  identity: {
    id: "MyPlex.username",
    name: "MyPlex.username",
    path: "/myplex/account",
  },
  name: "Plex",
  site: {
    example: "plex.example.com",
    kind: "host",
    name: "Plex server address (HTTPS)",
  },
});

/** The person's Plex account at plex.tv: the watchlist. */
export const account = defineService({
  api: {
    base_url: "https://discover.provider.plex.tv",
    withhold: ["authToken", "authenticationToken"],
  },
  auth: { in: "header", name: "X-Plex-Token", type: "api_key" },
  id: "plex-tv",
  name: "Plex account (watchlist)",
});
