import type { Service } from "connect/contracts";
// Plex is one sign-in: the person's Plex account, signed in by code as Plex's own apps do (a
// code confirmed at plex.tv), with no server address and no pasted token. Connect keeps the
// token. The servers the account reaches, its own or shared with it, are listed by plex.tv, and
// connect sends to each one, at an address plex.tv gives for it, with that server's own token,
// inside bounds it holds to (api.discovered). The four services below are one suite: one sign-in
// turns them all on, each token going only to its own origin.
import { defineService } from "connect/service";

/**
 * A stand-in for plex.tv on this machine, for a proof on a scratch engine: PLEX_TV_STAND_IN set by
 * whoever runs the worker, and taken only as http://127.0.0.1:<port>. Every Plex origin is then
 * that address; anything else, or nothing, leaves Plex's own.
 */
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d{2,5}$/u;
const given = process.env.PLEX_TV_STAND_IN;
const standIn = given !== undefined && LOOPBACK.test(given) ? given : undefined;

/** Plex's origin, or the stand-in on this machine in its place. */
const at = (origin: string) => standIn ?? origin;

/** The suite every Plex service belongs to: what connect names the account by. */
export const SUITE = { id: "plex", name: "Plex" } as const;

/** How the account signs in: a code confirmed at plex.tv, as Plex documents it for apps. */
const BY_CODE: Extract<Service["auth"], { readonly type: "pin" }> = {
  client_header: "X-Plex-Client-Identifier",
  code: "/code",
  expires_in: "/expiresIn",
  id: "/id",
  in: "header",
  link: "https://app.plex.tv/auth#?clientID={client}&code={code}&context%5Bdevice%5D%5Bproduct%5D={product}&forwardUrl={return}",
  name: "X-Plex-Token",
  poll: {
    every_seconds: 2,
    path: "/api/v2/pins/{id}",
    query: { code: "{code}" },
  },
  product: "iii",
  product_header: "X-Plex-Product",
  start: { path: "/api/v2/pins", query: { strong: "true" } },
  token: "/authToken",
  type: "pin",
};

// The code is asked for at plex.tv whichever service the sign-in starts from; a stand-in on this
// machine is every service's own origin, so it needs none.
const SIGN_IN: Service["auth"] =
  standIn === undefined ? { ...BY_CODE, origin: "https://plex.tv" } : BY_CODE;

/** Who signed in, asked of plex.tv for every service of the suite. */
const IDENTITY = {
  id: "uuid",
  name: "username",
  url: `${at("https://plex.tv")}/api/v2/user`,
} as const;

/** plex.tv's answers carry the account's token by these names: never handed on. */
const WITHHOLD = ["authToken", "authenticationToken", "accessToken"];

/** The Plex account at plex.tv, and the servers it reaches. */
export const plexTv = defineService({
  api: {
    base_url: at("https://plex.tv"),
    limits: "none",
    discovered: {
      bounds: {
        address_group: 1,
        host: String.raw`^([0-9a-f-]+)\.([0-9a-f]{32})\.plex\.direct$`,
        last_if: "/relay",
        local_if: "/local",
        private_if: "/owned",
        same_group: 2,
      },
      cache_seconds: 300,
      from: {
        path: "/api/v2/resources",
        query: { includeHttps: "1", includeIPv6: "1", includeRelay: "1" },
      },
      id: "/clientIdentifier",
      items: "",
      token: "/accessToken",
      uri: "/uri",
      uris: "/connections",
      // What the worker reads of plex.tv without naming a server, and all of it that reaches it.
      answers: [
        {
          keeps: {
            list: {
              fields: {
                clientIdentifier: "string",
                name: "string",
                owned: "boolean",
                provides: "string",
              },
            },
          },
          path: "/api/v2/resources",
        },
        { keeps: { fields: { uuid: "string" } }, path: "/api/v2/user" },
        {
          keeps: { fields: { consent: "boolean" } },
          path: "/api/v2/user/view_state_sync",
        },
      ],
    },
    withhold: WITHHOLD,
  },
  auth: SIGN_IN,
  id: "plex-tv",
  identity: IDENTITY,
  name: "Plex",
  suite: SUITE,
});

/** Plex's Discover: the watchlist. */
export const discover = defineService({
  api: {
    base_url: at("https://discover.provider.plex.tv"),
    limits: "none",
    withhold: WITHHOLD,
  },
  auth: SIGN_IN,
  id: "plex-discover",
  identity: IDENTITY,
  name: "Plex Discover",
  suite: SUITE,
});

/** Plex's metadata: the account's own watched state of an item, kept across servers. */
export const metadata = defineService({
  api: {
    base_url: at("https://metadata.provider.plex.tv"),
    limits: "none",
    withhold: WITHHOLD,
  },
  auth: SIGN_IN,
  id: "plex-metadata",
  identity: IDENTITY,
  name: "Plex metadata",
  suite: SUITE,
});

/** Plex's community service: the account's watch history, on any server. */
export const community = defineService({
  api: {
    base_url: at("https://community.plex.tv"),
    limits: "none",
    withhold: WITHHOLD,
  },
  auth: SIGN_IN,
  id: "plex-community",
  identity: IDENTITY,
  name: "Plex community",
  suite: SUITE,
});
