// What some services ask of a request or a token answer that the rest do not: a token answer whose
// scope is a list (Twitch), and the OAuth app's client id on every request (Twitch's Client-Id).
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { test } from "vitest";

import type { OAuthService } from "../src/contracts.ts";
import { listAccountsLive, requestLive } from "../src/functions.ts";
import { registerServiceLive, whyNot as whyNotSaid } from "../src/services.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

/** Why connect refuses a description, as the words it says. */
const whyNot = (service: Parameters<typeof whyNotSaid>[0]) =>
  whyNotSaid(service)?.text;

const provider = await startProvider();

test("a token answer whose scope is a list signs in and renews", async () => {
  const { close, run } = open(makeWorld());
  provider.scopeAsList = true;
  const exit = await run(
    Effect.gen(function* listed() {
      yield* connect(provider, "main");
      const accounts = yield* listAccountsLive.handler({});
      // The token runs out: the next call renews it, answered with a list again.
      provider.expireAccessToken();
      const call = yield* requestLive.handler({
        method: "GET",
        path: "/api/me",
        service: provider.service.id,
      });
      return { accounts, call };
    })
  );
  provider.scopeAsList = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  const [account] = exit.value.accounts.accounts;
  assert.equal(account?.status, "connected");
  assert.ok((account?.scopes?.length ?? 0) > 0);
  assert.equal(exit.value.call.status, 200);
  assert.ok(provider.refreshes > 0);
});

test("an API that wants the app's client id gets it on every request, as the account's own", async () => {
  const twitchLike: OAuthService = {
    ...provider.service,
    api: { ...provider.service.api, client_id_header: "Client-Id" },
  };
  const world = makeWorld();
  const { close, run } = open(world);
  const seen = provider.headers.length;
  provider.wantsClientId = true;
  const exit = await run(
    Effect.gen(function* withClientId() {
      // Asking who signed in is refused without it, so the sign-in itself proves it is sent.
      yield* connect(provider, "main", twitchLike);
      const accounts = yield* listAccountsLive.handler({});
      yield* requestLive.handler({
        method: "GET",
        path: "/api/me",
        service: twitchLike.id,
      });
      const refused = yield* Effect.exit(
        registerServiceLive.handler({
          ...twitchLike,
          api: { ...twitchLike.api, client_id_header: "Authorization" },
          id: "tasks-2",
        })
      );
      return { accounts, refused };
    })
  );
  provider.wantsClientId = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.accounts.accounts[0]?.status, "connected");
  const sent = provider.headers.slice(seen).map((each) => each["client-id"]);
  assert.ok(sent.length >= 2, "the identity request and the call");
  const [stored] = world.records("connect.accounts");
  const clientId: unknown =
    typeof stored === "object" && stored !== null
      ? Reflect.get(stored, "client_id")
      : undefined;
  assert.ok(typeof clientId === "string" && clientId !== "");
  for (const each of sent) {
    assert.equal(each, clientId, "the app the account signed in with");
  }
  assert.ok(Exit.isFailure(exit.value.refused));
  assert.match(
    String(exit.value.refused.cause),
    /api\.client_id_header may not be a header that belongs to the request or carries the credential/u
  );
});

test("only a service signed in to with an OAuth app may ask for its client id", () => {
  const { api } = provider.service;
  assert.match(
    whyNot({
      ...provider.service,
      api: { ...api, client_id_header: "Client-Id" },
      auth: { in: "header", name: "x-api-key", type: "api_key" },
    }) ?? "",
    /client_id_header is for a service people sign in to with an OAuth app/u
  );
  assert.match(
    whyNot({
      ...provider.service,
      api: { ...api, client_id_header: "x-api-key" },
      auth: { in: "header", name: "x-api-key", type: "api_key" },
    }) ?? "",
    /client_id_header may not be a header that belongs to the request or carries the credential/u
  );
});
