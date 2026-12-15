// The servers a Plex account reaches: which one the worker uses (the server setting, else the
// only one, else the one owned), every request to it naming it as connect's target, the list as
// plex::servers::list gives it, and a server shared with the account refusing what only its
// owner may do in words a person can act on. Against connect's stand-in; no Plex.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { listServers, listSessions, ServiceRefused } from "../src/contracts.ts";
import { functionsLive } from "../src/functions.ts";
import { choose } from "../src/server.ts";
import { plexTv } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { HOME, reaching, SETTINGS } from "./servers.ts";
import type { Listed } from "./servers.ts";

const RENTED: Listed = {
  clientIdentifier: "f00dfeed0123456789abcdef0123456789abcdef",
  name: "Rented",
  owned: false,
  provides: "server",
};
const PLAYER: Listed = {
  clientIdentifier: "player-1",
  name: "Living Room TV",
  owned: true,
  provides: "client,player",
};

const plain = (listed: Listed) => ({
  id: listed.clientIdentifier,
  name: listed.name,
  owned: listed.owned,
});

test("the server setting picks a server by name or id; without it, the only one, else the one the account owns", () => {
  const both = [plain(HOME), plain(RENTED)];
  assert.deepEqual(choose(both, "rented"), plain(RENTED));
  assert.deepEqual(choose(both, RENTED.clientIdentifier), plain(RENTED));
  assert.deepEqual(choose([plain(RENTED)], ""), plain(RENTED));
  assert.deepEqual(choose(both, ""), plain(HOME));
});

/** Why there is no server to use, or nothing when there is one. */
const none = (found: ReturnType<typeof choose>) =>
  "none" in found ? found.none : "";

test("no server to use is said, naming the servers there are", () => {
  const twoShared = [
    plain(RENTED),
    { ...plain(RENTED), id: "other", name: "Friend" },
  ];
  assert.match(
    none(choose(twoShared, "")),
    /reaches "Rented", "Friend": say which one in the server setting/u
  );
  assert.match(none(choose(twoShared, "attic")), /no server called "attic"/u);
  assert.match(none(choose([], "")), /reaches no server/u);
});

/** The worker's functions with the setting given, the account reaching `servers`. */
const reachingServers = (
  servers: readonly Listed[],
  answer: (sent: Sent) => { readonly status: number; readonly body: unknown },
  server = ""
) =>
  withConnect(
    serve(...functionsLive).pipe(
      Layer.provide(settings.of({ ...SETTINGS, server }))
    ),
    reaching(answer, servers),
    { service: plexTv.service }
  );

test("plex::servers::list gives the servers, not the players, with which one is used and none of their tokens", async () => {
  const { run } = reachingServers(
    [HOME, RENTED, PLAYER],
    () => ({ body: {}, status: 200 }),
    "Rented"
  );
  const result = await run(call(listServers, { account: "renting" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.servers, [
    { ...plain(HOME), chosen: false },
    { ...plain(RENTED), chosen: true },
  ]);
});

test("every request to the server names it as connect's target", async () => {
  const { run, sent } = reachingServers([HOME], () => ({
    body: { MediaContainer: {} },
    status: 200,
  }));
  const result = await run(call(listSessions, { account: "own" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const toServer = sent.filter(({ path }) => path === "/status/sessions");
  assert.deepEqual(
    toServer.map(({ service, target }) => `${service} ${target}`),
    [`plex-tv ${HOME.clientIdentifier}`]
  );
});

test("a server shared with the account that refuses says only its owner may do that", async () => {
  const { run } = reachingServers([RENTED], () => ({
    body: { errors: [{ message: "Forbidden" }] },
    status: 403,
  }));
  const result = await run(call(listSessions, { account: "shared" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused,
    JSON.stringify(result)
  );
  assert.match(
    result.failure.reason,
    /"Rented" is shared with this Plex account, and Plex lets only the server's owner do this/u
  );
});

test("a server the account owns that refuses says what the server said", async () => {
  const { run } = reachingServers([HOME], () => ({
    body: { errors: [{ message: "Forbidden" }] },
    status: 403,
  }));
  const result = await run(call(listSessions, { account: "owner" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused,
    JSON.stringify(result)
  );
  assert.doesNotMatch(result.failure.reason, /shared/u);
});
