// What connect hands the worker of plex.tv's answers is only what plex-tv declares it keeps
// (api.discovered.answers). Each answer, as plex.tv gives it, goes through connect's own copy
// with this worker's real declaration, and what comes out is read with the worker's own schema:
// every field the worker reads is there, and no token or address is.
import assert from "node:assert/strict";

import { copiedOut } from "connect/answer-kept";
import { Schema } from "effect";
import { test } from "vitest";

import { Resources } from "../src/server.ts";
import { plexTv } from "../src/service.ts";

/** What plex-tv declares the answer at a path keeps. */
const keptAt = (path: string) => {
  const declared = plexTv.service.api.discovered?.answers?.find(
    (answer) => answer.path === path
  );
  assert.ok(declared, `plex-tv declares what ${path} keeps`);
  return declared.keeps;
};

const SERVER_TOKEN = "a-server-token-0123456789";

/** plex.tv's /api/v2/resources, as it answers: a server the account owns, and a player. */
const RESOURCES = [
  {
    accessToken: SERVER_TOKEN,
    clientIdentifier: "home-server-0001",
    connections: [
      {
        IPv6: false,
        address: "192.0.2.10",
        local: true,
        port: 32_400,
        protocol: "https",
        relay: false,
        // check-public: allow-next-line a made-up address in Plex's form, to show it is dropped
        uri: "https://192-0-2-10.0123456789abcdef0123456789abcdef.plex.direct:32400",
      },
    ],
    createdAt: "2026-01-01T00:00:00Z",
    dnsRebindingProtection: false,
    httpsRequired: true,
    lastSeenAt: "2026-12-15T00:00:00Z",
    name: "Home",
    natLoopbackSupported: false,
    owned: true,
    platform: "Linux",
    presence: true,
    product: "Plex Media Server",
    productVersion: "1.41.0",
    provides: "server",
    publicAddress: "198.51.100.7",
    publicAddressMatches: true,
    relay: true,
    synced: false,
  },
  {
    accessToken: "a-player-token-0123456789",
    clientIdentifier: "phone-0002",
    connections: [],
    name: "A phone",
    owned: true,
    provides: "client,player",
  },
];

test("the servers the worker reads survive connect's copy with plex-tv's declaration, and nothing else", () => {
  const copy = copiedOut(keptAt("/api/v2/resources"), RESOURCES);
  assert.ok(copy, "the answer is of the declared kind");
  const servers = Schema.decodeUnknownSync(Resources)(copy.value);
  assert.deepEqual(servers, [
    {
      clientIdentifier: "home-server-0001",
      name: "Home",
      owned: true,
      provides: "server",
    },
    {
      clientIdentifier: "phone-0002",
      name: "A phone",
      owned: true,
      provides: "client,player",
    },
  ]);
  const kept = JSON.stringify(copy.value);
  for (const dropped of [SERVER_TOKEN, "plex.direct", "198.51.100.7"]) {
    assert.equal(kept.includes(dropped), false, dropped);
  }
});
