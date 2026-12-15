// What connect hands the worker of plex.tv's answers is only what plex-tv declares it keeps
// (api.discovered.answers). Each answer, as plex.tv gives it, goes through connect's own copy
// with this worker's real declaration, and what comes out is read with the worker's own schema:
// every field the worker reads is there, and no token or address is.
import assert from "node:assert/strict";

import { copiedOut } from "connect/answer-kept";
import { Schema } from "effect";
import { test } from "vitest";

import { Sync, User } from "../src/account-history.ts";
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

test("the account's id and whether it syncs survive the copy, and its token does not", () => {
  // plex.tv's /api/v2/user, trimmed: the account's token, and services each with a token.
  const user = copiedOut(keptAt("/api/v2/user"), {
    authToken: "an-account-token-0123456789",
    email: "someone@example.com",
    services: [{ identifier: "metadata", token: "a-service-token-01234" }],
    username: "someone",
    uuid: "a1b2c3d4e5f6",
  });
  assert.ok(user);
  assert.deepEqual(Schema.decodeUnknownSync(User)(user.value), {
    uuid: "a1b2c3d4e5f6",
  });
  assert.deepEqual(user.value, { uuid: "a1b2c3d4e5f6" });
  const sync = copiedOut(keptAt("/api/v2/user/view_state_sync"), {
    consent: true,
  });
  assert.ok(sync);
  assert.deepEqual(Schema.decodeUnknownSync(Sync)(sync.value), {
    consent: true,
  });
});
